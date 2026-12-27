import { CHEST_Q, NECK_Q, type Body, type BodyParams } from "./body";
import type { BodyPoint, Landmarks, Mask } from "./silhouette";
import type { Point } from "./photo";

/** 从侧面照得到的外观：一张背景已补成毛色的贴图，和它上面的对应点。 */
export interface Look { rgba: Uint8ClampedArray; width: number; height: number; points: Record<BodyPoint | "nose" | "crown" | "belly" | "frontPaw" | "rearPaw", Point> }

/** 按照片的比例调整体型。centimetres 是每像素的厘米数，loft 是照片里要扣掉的蓬松毛厚。 */
export function shapeFromPhoto(shape: BodyParams, points: Record<BodyPoint, Point>, ground: number, centimetres: number, loft = 0): BodyParams {
  const gap = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) * centimetres, clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));
  // 围度这里只用于外观，按当前的宽窄比例由深度推算。
  const ratio = (depth: number, girth: number, widthRatio: number) => { const h = ((1 - widthRatio) / (1 + widthRatio)) ** 2; return depth > 0 ? (Math.PI * depth * (1 + widthRatio) / 2) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h))) : girth; };
  const chestGirth = ratio(gap(points.chestTop, points.chestBottom) - 2 * loft, shape.chestGirth, shape.chestRatio), neckGirth = ratio(gap(points.neckTop, points.neckBottom) - 2 * loft, shape.neckGirth, 0.88);
  const across = { x: points.neckTop.x - points.neckBottom.x, y: points.neckBottom.y - points.neckTop.y };
  return {
    ...shape, chestGirth, neckGirth, backLength: gap(points.neckBase, points.tailBase),
    waistGirth: shape.waistGirth * (chestGirth / shape.chestGirth), legGirth: shape.legGirth * (chestGirth / shape.chestGirth),
    height: clamp((ground - points.neckBase.y) * centimetres, chestGirth * 0.4, chestGirth * 1.2),
    // 脖子的方向与横截线垂直。
    neckAngle: clamp((Math.atan2(Math.abs(across.x), across.y) * 180) / Math.PI, 5, 75),
  };
}

/** 身体模型侧面上与照片对应的点（厘米）。 */
export function bodyPoints(body: Body): Look["points"] {
  const at = (q: number, phi: number): Point => { const p = body.surface(q, phi); return { x: p[0], y: p[1] }; };
  const { nose } = body.face(), crown = { x: 0, y: -Infinity };
  const meshes = body.meshes();
  for (const mesh of meshes) if (mesh.part === "head") for (let i = 0; i < mesh.positions.length; i += 3) if (mesh.positions[i + 1] > crown.y) { crown.x = mesh.positions[i]; crown.y = mesh.positions[i + 1]; }
  const paws = meshes.filter(mesh => mesh.part === "leg").map(mesh => {
    const xs = mesh.positions.filter((_, i) => i % 3 === 0 && mesh.positions[i + 1] < body.params.height * 0.05);
    return (Math.min(...xs) + Math.max(...xs)) / 2;
  });
  return {
    tailBase: at(0, 0), neckBase: at(1, 0), chestTop: at(CHEST_Q, 0), chestBottom: at(CHEST_Q, Math.PI), belly: at(0.4, Math.PI),
    neckTop: at(NECK_Q, 0), neckBottom: at(NECK_Q, Math.PI), nose: { x: nose[0], y: nose[1] }, crown,
    frontPaw: { x: Math.max(...paws), y: 0 }, rearPaw: { x: Math.min(...paws), y: 0 },
  };
}

/** 薄板样条：把 from 平滑地变到 to，对应点处严格重合。 */
export function thinPlate(from: Point[], to: Point[]): (x: number, y: number) => Point {
  const n = from.length, size = n + 3, unit = Math.max(...from.map(p => Math.hypot(p.x - from[0].x, p.y - from[0].y))) || 1;
  const source = from.map(p => ({ x: p.x / unit, y: p.y / unit })), kernel = (d2: number) => d2 > 0 ? d2 * Math.log(d2) : 0;
  const rows = Array.from({ length: size }, (_, i) => {
    const row = new Float64Array(size + 2);
    if (i < n) {
      for (let j = 0; j < n; j++) row[j] = kernel((source[i].x - source[j].x) ** 2 + (source[i].y - source[j].y) ** 2);
      row[n] = 1; row[n + 1] = source[i].x; row[n + 2] = source[i].y; row[size] = to[i].x; row[size + 1] = to[i].y;
    } else for (let j = 0; j < n; j++) row[j] = i === n ? 1 : i === n + 1 ? source[j].x : source[j].y;
    return row;
  });
  for (let c = 0; c < size; c++) {
    let pivot = c;
    for (let r = c + 1; r < size; r++) if (Math.abs(rows[r][c]) > Math.abs(rows[pivot][c])) pivot = r;
    if (Math.abs(rows[pivot][c]) < 1e-10) throw new Error("标点重合或在一条线上，请拖开一些");
    [rows[c], rows[pivot]] = [rows[pivot], rows[c]];
    for (let r = 0; r < size; r++) if (r !== c) { const k = rows[r][c] / rows[c][c]; if (k) for (let j = c; j < size + 2; j++) rows[r][j] -= k * rows[c][j]; }
  }
  const weights = rows.map((row, i) => [row[size] / row[i], row[size + 1] / row[i]]);
  return (px, py) => {
    const x = px / unit, y = py / unit, out = [0, 1].map(k => weights[n][k] + weights[n + 1][k] * x + weights[n + 2][k] * y);
    for (let j = 0; j < n; j++) { const u = kernel((x - source[j].x) ** 2 + (y - source[j].y) ** 2); out[0] += weights[j][0] * u; out[1] += weights[j][1] * u; }
    return { x: out[0], y: out[1] };
  };
}

/** 身体侧面坐标 → 贴图坐标（0 到 1，v 朝下）。左右两侧用同一张照片。 */
export function photoMapping(body: Body, look: Look): (x: number, y: number) => [number, number] {
  const mine = bodyPoints(body), names = Object.keys(look.points) as (keyof Look["points"])[];
  const map = thinPlate(names.map(name => mine[name]), names.map(name => look.points[name]));
  return (x, y) => { const p = map(x, y); return [Math.min(1, Math.max(0, p.x / look.width)), Math.min(1, Math.max(0, p.y / look.height))]; };
}

/** 背景换成附近的毛色，模型比照片宽出来的地方就不会露出草地或地板。 */
export function fillBackground(rgba: Uint8ClampedArray, mask: Mask, inset = Math.max(2, Math.round(Math.max(mask.width, mask.height) / 180))): Uint8ClampedArray {
  const { width, height, data } = mask;
  interface Level { w: number; h: number; colour: Float32Array; weight: Float32Array }
  const levels: Level[] = [{ w: width, h: height, colour: new Float32Array(width * height * 3), weight: new Float32Array(width * height) }];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    // 最外面一圈常混着背景色，不采用。
    const solid = [-inset, 0, inset].every(dx => [-inset, 0, inset].every(dy => { const u = x + dx, v = y + dy; return u >= 0 && v >= 0 && u < width && v < height && data[v * width + u]; }));
    if (solid) { levels[0].weight[i] = 1; for (let c = 0; c < 3; c++) levels[0].colour[i * 3 + c] = rgba[i * 4 + c]; }
  }
  for (let last = levels[0]; last.w > 1 || last.h > 1; last = levels[levels.length - 1]) {
    const w = Math.ceil(last.w / 2), h = Math.ceil(last.h / 2), next: Level = { w, h, colour: new Float32Array(w * h * 3), weight: new Float32Array(w * h) };
    for (let y = 0; y < last.h; y++) for (let x = 0; x < last.w; x++) { const i = y * last.w + x, j = (y >> 1) * w + (x >> 1), k = last.weight[i]; next.weight[j] += k; for (let c = 0; c < 3; c++) next.colour[j * 3 + c] += last.colour[i * 3 + c] * k; }
    for (let j = 0; j < w * h; j++) if (next.weight[j]) { for (let c = 0; c < 3; c++) next.colour[j * 3 + c] /= next.weight[j]; next.weight[j] = 1; }
    levels.push(next);
  }
  for (let k = levels.length - 2; k >= 0; k--) {
    const { w, h, colour, weight } = levels[k], up = levels[k + 1];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (weight[i]) continue;
      // 双线性放大，避免补出来的颜色一块一块。
      const fx = Math.min(up.w - 1, Math.max(0, x / 2 - 0.25)), fy = Math.min(up.h - 1, Math.max(0, y / 2 - 0.25)), x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(up.w - 1, x0 + 1), y1 = Math.min(up.h - 1, y0 + 1), tx = fx - x0, ty = fy - y0;
      for (let c = 0; c < 3; c++) colour[i * 3 + c] = (up.colour[(y0 * up.w + x0) * 3 + c] * (1 - tx) + up.colour[(y0 * up.w + x1) * 3 + c] * tx) * (1 - ty) + (up.colour[(y1 * up.w + x0) * 3 + c] * (1 - tx) + up.colour[(y1 * up.w + x1) * 3 + c] * tx) * ty;
      weight[i] = 1;
    }
  }
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < width * height; i++) { for (let c = 0; c < 3; c++) out[i * 4 + c] = levels[0].colour[i * 3 + c]; out[i * 4 + 3] = 255; }
  return out;
}

export const lookPoints = (found: Landmarks, edited: Record<BodyPoint, Point>): Look["points"] => ({ ...edited, nose: found.nose, crown: found.crown, belly: found.belly, frontPaw: found.frontPaw, rearPaw: found.rearPaw });
