import type { Point, SidePoint } from "./photo";

/** 二值图，1 表示宠物。 */
export interface Mask { width: number; height: number; data: Uint8Array }

export function largestPart({ width, height, data }: Mask): Mask {
  const labels = new Int32Array(data.length), stack: number[] = [];
  let best = 0, bestSize = 0, label = 0;
  for (let start = 0; start < data.length; start++) {
    if (!data[start] || labels[start]) continue;
    label++;
    let size = 0;
    labels[start] = label; stack.push(start);
    while (stack.length) {
      const i = stack.pop()!, x = i % width;
      size++;
      for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) if (j >= 0 && j < data.length && data[j] && !labels[j]) { labels[j] = label; stack.push(j); }
    }
    if (size > bestSize) { best = label; bestSize = size; }
  }
  return { width, height, data: Uint8Array.from(labels, value => Number(best > 0 && value === best)) };
}

export function bounds({ width, data }: Mask): { x0: number; y0: number; x1: number; y1: number; area: number } | undefined {
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1, area = 0;
  data.forEach((value, i) => { if (!value) return; const x = i % width, y = Math.floor(i / width); area++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); });
  return area ? { x0, y0, x1, y1, area } : undefined;
}

/** 到最近零点的平方距离（Felzenszwalb）。画面边缘之外算零点。 */
function squaredDistance(zero: (i: number) => boolean, width: number, height: number, border: boolean): Float64Array {
  const far = 1e9, grid = new Float64Array(width * height);
  for (let i = 0; i < grid.length; i++) grid[i] = zero(i) ? 0 : far;
  const line = (n: number, at: (k: number) => number) => {
    const f = Array.from({ length: n + 2 }, (_, k) => k === 0 || k === n + 1 ? (border ? 0 : far) : grid[at(k - 1)]);
    const v = [0], z = [-Infinity, Infinity];
    for (let q = 1; q < n + 2; q++) {
      let s: number;
      do { const p = v[v.length - 1]; s = (f[q] + q * q - f[p] - p * p) / (2 * q - 2 * p); if (s > z[v.length - 1]) break; v.pop(); z.length = v.length + 1; } while (v.length);
      v.push(q); z[v.length - 1] = v.length === 1 ? -Infinity : s; z[v.length] = Infinity;
    }
    for (let q = 1, k = 0; q <= n; q++) { while (z[k + 1] < q) k++; grid[at(q - 1)] = (q - v[k]) ** 2 + f[v[k]]; }
  };
  for (let x = 0; x < width; x++) line(height, y => y * width + x);
  for (let y = 0; y < height; y++) line(width, x => y * width + x);
  return grid;
}

/** 去掉比半径 r 细的部分，例如尾巴和腿。 */
function open({ width, height, data }: Mask, r: number): Mask {
  const inside = squaredDistance(i => !data[i], width, height, true), limit = r * r;
  const near = squaredDistance(i => inside[i] >= limit, width, height, false);
  return { width, height, data: Uint8Array.from(near, value => Number(value < limit)) };
}

/** 双线性或最近邻都不需要：标点只要轮廓，缩到长边 320 足够。 */
function shrink(mask: Mask, longest: number): { small: Mask; scale: number } {
  const scale = Math.min(1, longest / Math.max(mask.width, mask.height)), width = Math.round(mask.width * scale), height = Math.round(mask.height * scale), data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[y * width + x] = mask.data[Math.min(mask.height - 1, Math.floor((y + 0.5) / scale)) * mask.width + Math.min(mask.width - 1, Math.floor((x + 0.5) / scale))];
  return { small: { width, height, data }, scale };
}

export type BodyPoint = Exclude<SidePoint, "cardA" | "cardB">;
export interface Landmarks { points: Record<BodyPoint, Point>; /** 头朝右 */ facesRight: boolean; /** 最低的脚 */ ground: number; /** 口鼻最前端 */ nose: Point; /** 头顶（不含耳尖） */ crown: Point; /** 腰下的腹部、前脚和后脚，贴图用 */ belly: Point; frontPaw: Point; rearPaw: Point; /** 看起来是正侧面，也没有扭头挡住肩膀 */ sideOn: boolean }

export const JOINTS = ["leftEye", "rightEye", "nose", "neck", "tail", "leftShoulder", "leftElbow", "leftFrontPaw", "rightShoulder", "rightElbow", "rightFrontPaw", "leftHip", "leftKnee", "leftRearPaw", "rightHip", "rightKnee", "rightRearPaw"] as const;
export type Joint = Point & { /** 模型的把握，1 左右就是很有把握 */ sure: number };
/** 关节点模型的输出，照片坐标。肩和髋指腿离开躯干的地方。 */
export type Joints = Record<(typeof JOINTS)[number], Joint>;

interface Stance { facesRight: boolean; tail: Point; neck: Point; eyes: Point; leg: number; hind: number; sideOn: boolean }

/** 从关节点看是不是站着、有多正。坐着、趴着或看不清时返回空。 */
function stance(joints: Joints): Stance | undefined {
  const { neck, tail, leftShoulder, rightShoulder, leftHip, rightHip } = joints;
  if ([neck, tail, leftShoulder, rightShoulder, leftHip, rightHip].some(joint => joint.sure < 0.4)) return undefined;
  const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }), foot = (a: Joint, b: Joint) => Math.max(...[a, b].map(paw => paw.sure > 0.3 ? paw.y : -Infinity));
  const shoulder = middle(leftShoulder, rightShoulder), hip = middle(leftHip, rightHip), long = Math.abs(shoulder.x - tail.x);
  const front = foot(joints.leftFrontPaw, joints.rightFrontPaw), rear = foot(joints.leftRearPaw, joints.rightRearPaw);
  if (front - shoulder.y < long * 0.12 || rear - hip.y < long * 0.12 || Math.abs(front - rear) > long * 0.35) return undefined;
  // 斜着拍时，左右肩和左右髋朝同一边错开。走路时一前一后，会互相抵消。
  const aside = Math.abs(leftShoulder.x - rightShoulder.x + leftHip.x - rightHip.x) / 2;
  return { facesRight: shoulder.x > hip.x, tail, neck, eyes: middle(joints.leftEye, joints.rightEye), leg: shoulder.x, hind: hip.x, sideOn: aside < long * 0.17 };
}

/**
 * 从正侧面、站立的轮廓猜标点。有关节点时用它定腿、尾根和脖子，准得多。只有轮廓时，前腿、臀部和胸部的
 * 相对位置取自标准狗体，所以只是起点，用户要检查并拖动。坐姿、趴姿或斜着拍时返回空。
 */
export function guessLandmarks(full: Mask, joints?: Joints): Landmarks | undefined {
  const stand = joints && stance(joints);
  if (joints && !stand) return undefined;
  const { small, scale } = shrink(largestPart(full), 320), { width: W, height: H } = small, box = bounds(small);
  if (!box || box.area < 400) return undefined;
  const thickest = Math.sqrt(squaredDistance(i => !small.data[i], W, H, true).reduce((a, b) => Math.max(a, b), 0));
  const noTail = open(small, thickest * 0.3), tall = box.y1 - box.y0;
  // 头在最高处：看最高的一段轮廓偏向哪边。
  let high = 0, highCount = 0, all = 0, count = 0;
  const top = bounds(noTail)!.y0;
  noTail.data.forEach((value, i) => { if (!value) return; const x = i % W; all += x; count++; if (Math.floor(i / W) < top + tall * 0.16) { high += x; highCount++; } });
  const facesRight = stand?.facesRight ?? high / highCount > all / count;
  // 统一成头朝右再算。
  const turn = (x: number) => facesRight ? x : W - 1 - x, local = (p: Point): Point => ({ x: turn(p.x * scale - 0.5), y: p.y * scale - 0.5 });
  const at = (mask: Mask, x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && mask.data[Math.round(y) * W + Math.round(facesRight ? x : W - 1 - x)] === 1;
  const trunk = largestPart(open(small, thickest * 0.6)), body = bounds(trunk);
  if (!body) return undefined;
  const rear = facesRight ? body.x0 : W - 1 - body.x1, front = facesRight ? body.x1 : W - 1 - body.x0;

  const ground = box.y1;
  // 前腿：离地不远处最靠前的一段。两条前腿错开时取整段的中间。
  const legsFromOutline = () => {
    const runs: [number, number][] = [], band = (x: number) => [0.1, 0.14, 0.18, 0.22].filter(share => at(small, x, ground - tall * share)).length >= 2;
    for (let x = 0; x < W; x++) if (band(x)) { const last = runs[runs.length - 1]; if (last && x - last[1] <= 2) last[1] = x; else runs.push([x, x]); }
    if (runs.length < 2) return undefined;
    const lastRun = runs[runs.length - 1], reach = (front - rear) * 0.16, group = runs.filter(run => lastRun[0] - run[1] < reach), others = runs.filter(run => !group.includes(run));
    if (!others.length) return undefined;
    // 正侧面时两条前腿几乎重合，张得很开说明是斜着拍的。
    return { leg: (group[0][0] + lastRun[1]) / 2, hind: (others[0][0] + others[others.length - 1][1]) / 2, spread: lastRun[1] - group[0][0] };
  };
  const legs = stand ? { leg: turn(stand.leg * scale), hind: turn(stand.hind * scale), spread: 0 } : legsFromOutline();
  if (!legs) return undefined;
  const { leg, hind } = legs;

  // 有关节点时从躯干里往上下找，不会碰到悬在背上方的耳朵和翘起的尾巴。
  const root = stand && local(stand.tail), middle = stand && local(stand.neck);
  const seed = root && middle && Math.max(root.y, middle.y) + Math.abs(middle.x - root.x) * 0.08;
  const column = (mask: Mask, x: number, from: number): [number, number] | undefined => {
    let y0 = from;
    if (seed !== undefined && at(mask, x, seed)) { y0 = Math.round(seed); while (at(mask, x, y0 - 1)) y0--; }
    while (y0 < H && !at(mask, x, y0)) y0++;
    if (y0 >= H) return undefined;
    let y1 = y0;
    while (at(mask, x, y1 + 1)) y1++;
    return [y0, y1];
  };
  const rump = column(trunk, rear + thickest * 0.5, 0);
  if (!rump) return undefined;
  const back = (root ? leg - root.x : leg - rear - ((rump[1] - rump[0]) / 2) * 0.55) / 0.84;
  // 屁股被画面边缘切掉时，尾根是猜的。
  if (root && root.x < back * 0.1 && (facesRight ? box.x0 : W - 1 - box.x1) < 2) return undefined;
  if (back < tall * 0.35 || back > tall * 2.2) return undefined;
  const base = leg - back * 0.84, topAt = (x: number) => column(noTail, x, 0)?.[0];
  let tailY = column(trunk, Math.max(base, rear + thickest * 0.25), 0)?.[0];
  let chestX = base + back * 0.72, chest = column(small, chestX, topAt(chestX) ?? 0);
  // 被腿挡住时往后退到能看见胸底的地方。
  const blocked = (x: number, bottom: number) => { const bare = column(trunk, x, 0); return !bare || bottom - bare[1] > thickest * 0.2; };
  while (chest && blocked(chestX, chest[1]) && chestX > base + back * 0.45) { chestX--; chest = column(small, chestX, topAt(chestX) ?? 0); }
  // 粗腿会被当成躯干。继续往后退，到下沿不再往腿上掉为止。
  if (stand) for (const step = back * 0.05; chest && chestX - step > base + back * 0.45; chestX--) {
    const next = column(small, chestX - step, topAt(chestX - step) ?? 0);
    chest = column(small, chestX, topAt(chestX) ?? 0);
    if (!chest || !next || chest[1] - next[1] < back * 0.025) break;
  }
  if (tailY === undefined || !chest || chest[1] > ground - tall * 0.1) return undefined;
  const depth = chest[1] - chest[0];
  // 颈根：沿背线往前走，到轮廓明显高出背线的延长线为止。抬头的狗脖子几乎竖直，不能按比例推。
  const line: Point[] = [];
  for (let x = base + back * 0.3; x <= chestX; x++) { const y = topAt(x); if (y !== undefined) line.push({ x, y }); }
  if (line.length < 5) return undefined;
  const mx = line.reduce((sum, p) => sum + p.x, 0) / line.length, my = line.reduce((sum, p) => sum + p.y, 0) / line.length;
  const slope = Math.max(-0.25, Math.min(0.25, line.reduce((sum, p) => sum + (p.x - mx) * (p.y - my), 0) / line.reduce((sum, p) => sum + (p.x - mx) ** 2, 0)));
  // 卷尾和背连成一片时，尾根会被抬高，用背线的延长线兜住。
  tailY = Math.max(tailY, my + slope * (base - mx) - depth * 0.12);
  let neckX = chestX;
  const eyes = stand && local(stand.eyes), furthest = middle ? Math.max(chestX + 1, Math.min(base + back * 1.1, middle.x)) : base + back;
  while (neckX < furthest) { const y = topAt(neckX + 1); if (y === undefined || my + slope * (neckX + 1 - mx) - y > depth * 0.18) break; neckX++; }
  const neckY = topAt(neckX)!;

  // 脖子：从肩前往斜上方走一小段，找最窄的横截线。走远了会碰到下巴或口鼻。
  let neck: { a: Point; b: Point; width: number } | undefined;
  const start = { x: neckX, y: neckY + depth * 0.4 };
  const edge = (p: Point, dx: number, dy: number) => { let k = 0; while (at(small, p.x + dx * k, p.y + dy * k)) k += 0.5; return { x: p.x + dx * k, y: p.y + dy * k }; };
  const across = (p: Point, angle: number) => {
    const c = Math.cos(angle * Math.PI / 180), s = Math.sin(angle * Math.PI / 180);
    if (!at(small, p.x, p.y)) return;
    const a = edge(p, -s, -c), b = edge(p, s, c), width = Math.hypot(a.x - b.x, a.y - b.y);
    if (width > depth * 0.3 && b.y < chest[1] && (!neck || width < neck.width)) neck = { a, b, width };
  };
  if (middle && eyes) {
    // 从颈部中间往头的方向找，不超过一半，免得量到头。
    const along = Math.atan2(middle.y - eyes.y, eyes.x - middle.x) * 180 / Math.PI;
    for (let share = 0; share <= 0.45; share += 0.05) for (let tilt = -25; tilt <= 25; tilt += 5) across({ x: middle.x + (eyes.x - middle.x) * share, y: middle.y + (eyes.y - middle.y) * share }, Math.max(0, Math.min(90, along)) + tilt);
  } else for (let angle = 25; angle <= 75; angle += 5) for (let far = 0.1; far <= 0.2; far += 0.02) across({ x: start.x + Math.cos(angle * Math.PI / 180) * far * back, y: start.y - Math.sin(angle * Math.PI / 180) * far * back }, angle);
  if (!neck) return undefined;

  let nose: Point = { x: 0, y: 0 }, crown: Point = { x: 0, y: H };
  const blunt = open(small, thickest * 0.2);
  for (let y = box.y0; y < chest[1]; y++) for (let x = W - 1; x > neckX; x--) if (at(blunt, x, y)) { if (x > nose.x) nose = { x, y }; break; }
  for (let x = Math.round(neckX); x < W; x++) { const y = topAt(x); if (y !== undefined && y < crown.y) crown = { x, y }; }
  // 腹部取胸底和臀部之间的轮廓下沿，被腿挡住时用胸底代替。
  const bellyX = base + back * 0.4, under = column(trunk, bellyX, 0);
  const out = (p: Point): Point => ({ x: ((facesRight ? p.x : W - 1 - p.x) + 0.5) / scale, y: (p.y + 0.5) / scale });
  return {
    points: { neckBase: out({ x: neckX, y: neckY }), tailBase: out({ x: base, y: tailY }), chestTop: out({ x: chestX, y: chest[0] }), chestBottom: out({ x: chestX, y: chest[1] + 1 }), neckTop: out(neck.a), neckBottom: out(neck.b) },
    facesRight, ground: (ground + 1) / scale, nose: out(nose), crown: out(crown), belly: out({ x: bellyX, y: under ? under[1] : chest[1] }), frontPaw: out({ x: leg, y: ground }), rearPaw: out({ x: hind, y: ground }), sideOn: stand?.sideOn ?? legs.spread < back * 0.25,
  };
}

/** 引导滤波：让粗糙的概率图贴合照片里的边缘。guide 是 0 到 1 的灰度。 */
export function guidedFilter(guide: Float32Array, source: Float32Array, width: number, height: number, radius: number, epsilon: number): Float32Array {
  const mean = (values: ArrayLike<number>): Float32Array => {
    const sums = new Float64Array((width + 1) * (height + 1)), out = new Float32Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0, row = 0; x < width; x++) { row += values[y * width + x]; sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row; }
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius), x1 = Math.min(width, x + radius + 1), y0 = Math.max(0, y - radius), y1 = Math.min(height, y + radius + 1);
      out[y * width + x] = (sums[y1 * (width + 1) + x1] - sums[y0 * (width + 1) + x1] - sums[y1 * (width + 1) + x0] + sums[y0 * (width + 1) + x0]) / ((x1 - x0) * (y1 - y0));
    }
    return out;
  };
  const g = mean(guide), s = mean(source), gg = mean(guide.map(v => v * v)), gs = mean(guide.map((v, i) => v * source[i]));
  const a = g.map((v, i) => (gs[i] - v * s[i]) / (gg[i] - v * v + epsilon)), b = s.map((v, i) => v - a[i] * g[i]), ma = mean(a), mb = mean(b);
  return guide.map((v, i) => ma[i] * v + mb[i]);
}

/**
 * 用颜色修正粗糙的概率图：有把握的地方统计狗和背景各自的颜色，再重新判断边缘附近的像素。
 * 毛色和背景太像时不改动。rgb 是每像素三个 0 到 255 的值。
 */
export function refineByColour(rgb: Uint8ClampedArray, rough: Float32Array, width: number, height: number): Float32Array {
  const reach = Math.max(4, Math.max(width, height) / 22), bins = 24, count = width * height;
  const inside = squaredDistance(i => rough[i] <= 0.5, width, height, false), outside = squaredDistance(i => rough[i] > 0.5, width, height, false);
  const bin = (i: number, c: number) => (rgb[i * 3 + c] / 256) * bins - 0.5, radius = Math.max(2, Math.round(Math.max(width, height) / 160));
  const grey = Float32Array.from({ length: count }, (_, i) => (0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2]) / 255);
  let now = rough;
  for (let round = 0; round < 3; round++) {
    const tables = [new Float32Array(bins ** 3), new Float32Array(bins ** 3)];
    for (let i = 0; i < count; i++) {
      // 背景只取狗附近的，远处的颜色没有参考价值。
      const pet = now[i] > 0.5;
      if (!pet && outside[i] > (reach * 5) ** 2) continue;
      if (round === 0 && (pet ? inside[i] : outside[i]) < (reach * 0.4) ** 2) continue;
      tables[Number(pet)][[0, 1, 2].reduce((k, c) => k * bins + Math.max(0, Math.round(bin(i, c))), 0)]++;
    }
    const [back, pet] = tables.map(table => {
      let values = table;
      for (const step of [1, bins, bins * bins]) for (let pass = 0; pass < 2; pass++) {
        const next = new Float32Array(values.length);
        for (let k = 0; k < values.length; k++) { const at = Math.floor(k / step) % bins; next[k] = values[k] / 2 + (at > 0 ? values[k - step] / 4 : values[k] / 4) + (at < bins - 1 ? values[k + step] / 4 : values[k] / 4); }
        values = next;
      }
      const total = values.reduce((a, b) => a + b, 0) || 1;
      return values.map(value => value / total + 1e-6);
    });
    const next = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const deep = rough[i] > 0.5 ? Math.sqrt(inside[i]) : -Math.sqrt(outside[i]);
      if (Math.abs(deep) > reach) { next[i] = Number(deep > 0); continue; }
      const k = [0, 1, 2].reduce((sum, c) => sum * bins + Math.max(0, Math.round(bin(i, c))), 0);
      // 颜色证据加上离网络轮廓的远近。
      next[i] = 1 / (1 + Math.exp(-(Math.max(-4, Math.min(4, Math.log(pet[k] / back[k]))) + (deep / reach) * 4)));
    }
    now = guidedFilter(grey, next, width, height, radius, 1e-3);
  }
  let both = 0, either = 0;
  for (let i = 0; i < count; i++) { const a = now[i] > 0.5, b = rough[i] > 0.5; both += Number(a && b); either += Number(a || b); }
  return both > 0.75 * either ? now : rough;
}
