import { alignToBody } from "./align";
import { Body, CHEST_Q, ellipsePerimeter, NECK_Q, type BodyParams } from "./body";
import { shapeFromPhoto } from "./look";
import type { Point } from "./photo";
import { scanGirth } from "./scan";
import { bounds, guessLandmarks, type BodyPoint, type Joints, type Landmarks, type Mask } from "./silhouette";
import { TEMPLATES, type Species } from "./species";

/**
 * 数据平台用的测量。这里的长度都没有真实尺度：照片以像素计，扫描以模型单位计，
 * 全部随尺度等比变化，乘上“每单位多少厘米”才是厘米。毛厚也还没有扣掉。
 */
export type RawName = "back" | "height" | "chest" | "neck" | "waist" | "depth" | "width";
export type Raw = Partial<Record<RawName, number>>;

const WAIST_Q = 0.4;
const gap = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const girth = (depth: number, ratio: number) => ellipsePerimeter(depth / 2, (depth * ratio) / 2);

/** 侧面照上的点 → 各部位。宽度看不见，按体型比例推算。 */
export function measureSide(points: Record<BodyPoint, Point>, ground: number, belly: Point | undefined, shape: BodyParams): Raw {
  const { neckBase, tailBase, chestTop, chestBottom, neckTop, neckBottom } = points;
  const depth = gap(chestTop, chestBottom), raw: Raw = {
    back: gap(neckBase, tailBase), height: ground - neckBase.y, depth,
    chest: girth(depth, shape.chestRatio), neck: girth(gap(neckTop, neckBottom), 0.88),
  };
  // 腰的上沿取胸背部到尾根的连线。
  if (belly && Math.abs(tailBase.x - chestTop.x) > 1) {
    const t = (belly.x - chestTop.x) / (tailBase.x - chestTop.x), deep = belly.y - (chestTop.y + (tailBase.y - chestTop.y) * t);
    if (t > 0 && t < 1 && deep > 0) raw.waist = girth(deep, (shape.chestRatio + 0.85) / 2);
  }
  return raw;
}

const FINE = 280;

/** 填上轮廓里的小洞。点稀的地方会漏出针眼，让躯干显得很细，标点就找不到了。 */
function fillHoles(data: Uint8Array, width: number, height: number, largest: number) {
  const seen = data.slice();
  for (let start = 0; start < data.length; start++) {
    if (seen[start]) continue;
    const hole = [start];
    let open = false;
    seen[start] = 1;
    for (let k = 0; k < hole.length; k++) {
      const i = hole[k], x = i % width, y = Math.floor(i / width);
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) { open = true; continue; }
      for (const j of [i - 1, i + 1, i - width, i + width]) if (!seen[j]) { seen[j] = 1; hole.push(j); }
    }
    if (!open && hole.length <= largest) for (const i of hole) data[i] = 1;
  }
}

/** 把转正的点云投到侧面，得到没有透视的轮廓。x 朝头，y 朝上。 */
export function sideMask(points: ArrayLike<number>): { mask: Mask; back: (p: Point) => Point; unit: number } {
  const xs: number[] = [], ys: number[] = [];
  for (let i = 0; i + 2 < points.length; i += 3) { xs.push(points[i]); ys.push(points[i + 1]); }
  const range = (values: number[]) => { const sorted = Float64Array.from(values).sort(), at = (q: number) => sorted[Math.round(q * (sorted.length - 1))]; return [at(0.002), at(0.998)]; };
  const [x0, x1] = range(xs), [y0, y1] = range(ys), unit = Math.max(x1 - x0, y1 - y0) / FINE;
  if (!(unit > 0)) throw new Error("模型里没有可用的点");
  const pad = 6, width = Math.ceil((x1 - x0) / unit) + 2 * pad, height = Math.ceil((y1 - y0) / unit) + 2 * pad;
  let data = new Uint8Array(width * height);
  xs.forEach((x, i) => { const u = Math.round((x - x0) / unit) + pad, v = Math.round((y1 - ys[i]) / unit) + pad; if (u >= 0 && v >= 0 && u < width && v < height) data[v * width + u] = 1; });
  // 先扩后缩，补上点与点之间的空隙，轮廓不变大。
  const spread = (from: Uint8Array, value: number) => {
    const out = from.slice();
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (from[y * width + x] === value) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < width && v < height) out[v * width + u] = value; }
    return out;
  };
  for (const value of [1, 1, 1, 0, 0, 0]) data = spread(data, value);
  fillHoles(data, width, height, width * height * 0.002);
  return { mask: { width, height, data }, back: p => ({ x: (p.x - 0.5 - pad) * unit + x0, y: y1 - (p.y - 0.5 - pad) * unit }), unit };
}

export interface ScanResult { raw: Raw; /** 靠标点还是靠整体贴合定位 */ method: "landmarks" | "align" }

/** 转正的点云 → 各部位。 */
export function measureScan(points: ArrayLike<number>, template: BodyParams): ScanResult {
  const { mask, back, unit } = sideMask(points), found = guessLandmarks(mask);
  let body: Body, moved: Float64Array, scale: number, method: ScanResult["method"];
  const place = (to: (x: number, y: number, z: number) => number[]) => { const out = new Float64Array(points.length); for (let i = 0; i + 2 < points.length; i += 3) out.set(to(points[i], points[i + 1], points[i + 2]), i); return out; };
  // 左右方向的中线取躯干点的中位数。
  const middle = Float64Array.from({ length: Math.floor(points.length / 3) }, (_, i) => points[i * 3 + 2]).sort()[Math.floor(points.length / 6)];
  if (found) {
    // 统一放大到和模板一样大，体型函数里的切片厚度才有意义。
    scale = template.backLength / (gap(found.points.neckBase, found.points.tailBase) * unit);
    const shape = shapeFromPhoto(template, found.points, found.ground, unit * scale);
    body = new Body(shape);
    const a = body.surface(0, 0), b = body.surface(1, 0), p = back(found.points.tailBase), q = back(found.points.neckBase), side = Math.sign(q.x - p.x) || 1;
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.atan2(q.y - p.y, (q.x - p.x) * side), c = Math.cos(turn), s = Math.sin(turn);
    moved = place((x, y, z) => { const u = (x - p.x) * scale * side, v = (y - p.y) * scale; return [a[0] + u * c - v * s, a[1] + u * s + v * c, (z - middle) * scale * side]; });
    method = "landmarks";
  } else {
    const box = bounds(mask);
    if (!box) throw new Error("模型里没有可用的点");
    body = new Body(template);
    const low = [Infinity, Infinity], high = [-Infinity, -Infinity];
    for (const { positions } of body.meshes()) for (let i = 0; i < positions.length; i += 3) for (const k of [0, 1]) { low[k] = Math.min(low[k], positions[i + k]); high[k] = Math.max(high[k], positions[i + k]); }
    const first = (high[1] - low[1]) / ((box.y1 - box.y0) * unit), centre = back({ x: (box.x0 + box.x1) / 2, y: box.y1 });
    const rough = place((x, y, z) => [(x - centre.x) * first + (low[0] + high[0]) / 2, (y - centre.y) * first, (z - middle) * first]);
    const fit = alignToBody(rough, body), cy = Math.cos(fit.yaw), sy = Math.sin(fit.yaw), cp = Math.cos(fit.pitch), sp = Math.sin(fit.pitch);
    moved = new Float64Array(rough.length);
    for (let i = 0; i < rough.length; i += 3) {
      const x = rough[i] - fit.centre[0], y = rough[i + 1] - fit.centre[1], z = rough[i + 2] - fit.centre[2], rx = x * cy + z * sy;
      moved.set([fit.scale * (rx * cp - y * sp) + fit.centre[0] + fit.move[0], fit.scale * (rx * sp + y * cp) + fit.centre[1] + fit.move[1], fit.scale * (z * cy - x * sy) + fit.centre[2] + fit.move[2]], i);
    }
    scale = first * fit.scale;
    method = "align";
  }
  const raw: Raw = { back: body.params.backLength / scale };
  // 整体贴合只知道大小，肩高是模板的比例，不能当成量出来的。
  if (found) raw.height = (found.ground - found.points.neckBase.y) * unit;
  // 软尺量的是脖子最细处。单一位置容易碰到下巴或肩膀，所以在附近各量一圈取最小。
  for (const [name, spots, thickest] of [["chest", [CHEST_Q], 4], ["neck", [1.15, 1.25, NECK_Q, 1.35, 1.45, 1.55, 1.65], 1.5], ["waist", [WAIST_Q], 4]] as const) {
    const found = spots.flatMap(q => { try { return [scanGirth(moved, body, q, thickest).value]; } catch { return []; } });
    // 点不够的部位不给数。
    if (found.length) raw[name] = Math.min(...found) / scale;
  }
  if (raw.chest === undefined) throw new Error("胸部的点太少，量不出胸围");
  const [depth, width] = chestBox(moved, body);
  return { raw: { ...raw, depth: depth / scale, width: width / scale }, method };
}

/** 胸部切片的上下和左右跨度。 */
function chestBox(points: ArrayLike<number>, body: Body): [number, number] {
  const ring = body.ringAt(CHEST_Q), up: number[] = [], side: number[] = [];
  for (let i = 0; i + 2 < points.length; i += 3) {
    const dy = points[i + 1] - ring.center[1], z = points[i + 2], far = Math.hypot(dy / ring.halfUp, z / ring.halfSide);
    if (Math.abs(points[i] - ring.center[0]) > 2 || far < 0.5 || far > 1.6) continue;
    // 只取正上正下和正左正右的点，避开前腿。
    if (Math.abs(z) < ring.halfSide * 0.35) up.push(dy);
    if (Math.abs(dy) < ring.halfUp * 0.35) side.push(z);
  }
  const span = (values: number[]) => { values.sort((a, b) => a - b); return values.length < 6 ? NaN : values[Math.floor((values.length - 1) * 0.97)] - values[Math.ceil((values.length - 1) * 0.03)]; };
  return [span(up), span(side)];
}

export interface SideResult { landmarks: Landmarks; raw: Raw; /** 正侧面，而且各部位比例说得通 */ trusted: boolean }

type Limits = { depth: [number, number]; height: [number, number]; neck: [number, number]; tilt: number };
// 站立猫狗的常见比例，放得比较宽。扭头、弯背、趴着或抠到旁边的人时，标点会落在这些范围之外。
const NORMAL: Record<Species, Limits> = {
  dog: { depth: [0.3, 0.65], height: [0.5, 1.35], neck: [0.4, 0.95], tilt: 0.25 },
  cat: { depth: [0.25, 0.52], height: [0.5, 1.1], neck: [0.4, 0.95], tilt: 0.25 },
};
// 有关节点时已经确认是站着的，只拦明显不对的，免得漏掉腿长或身子短的品种。
const WIDE: Record<Species, Limits> = {
  dog: { depth: [0.28, 0.75], height: [0.4, 1.6], neck: [0.35, 1], tilt: 0.35 },
  cat: { depth: [0.25, 0.65], height: [0.4, 1.4], neck: [0.35, 1], tilt: 0.35 },
};

export function plausible({ points }: Landmarks, raw: Raw, species: Species, limits = NORMAL): boolean {
  const within = (value: number, [low, high]: readonly [number, number]) => value >= low && value <= high, { depth, height, neck, tilt } = limits[species];
  return Math.abs(points.neckBase.y - points.tailBase.y) < raw.back! * tilt && within(raw.depth! / raw.back!, depth)
    && within(raw.height! / raw.back!, height) && within(gap(points.neckTop, points.neckBottom) / raw.depth!, neck);
}

export function analyseSide(mask: Mask, species: Species, joints?: Joints): SideResult | undefined {
  const landmarks = guessLandmarks(mask, joints);
  if (!landmarks) return undefined;
  const raw = measureSide(landmarks.points, landmarks.ground, landmarks.belly, TEMPLATES[species]);
  return { landmarks, raw, trusted: landmarks.sideOn && plausible(landmarks, raw, species, joints ? WIDE : NORMAL) };
}
