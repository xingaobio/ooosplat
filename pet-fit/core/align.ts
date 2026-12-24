import type { Body, Vec3 } from "./body";

/** 相似变换：p' = scale·R·(p − centre) + centre + move，R 先绕竖轴转 yaw，再绕左右轴转 pitch（弧度）。 */
export interface Alignment { scale: number; yaw: number; pitch: number; move: Vec3; centre: Vec3; /** 对齐后的典型距离，厘米 */ error: number }

/** 每隔若干点取一个，得到大约 count 个点。 */
function sample(points: ArrayLike<number>, count: number): Float64Array {
  const total = Math.floor(points.length / 3), step = Math.max(1, total / count), out: number[] = [];
  for (let i = 0; i < total; i += step) { const at = Math.floor(i) * 3; out.push(points[at], points[at + 1], points[at + 2]); }
  return Float64Array.from(out);
}

function transform(points: Float64Array, { scale, yaw, pitch, move, centre }: Omit<Alignment, "error">): Float64Array {
  const out = new Float64Array(points.length), cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  for (let i = 0; i < points.length; i += 3) {
    const x = points[i] - centre[0], y = points[i + 1] - centre[1], z = points[i + 2] - centre[2];
    const rx = x * cy + z * sy, rz = z * cy - x * sy;
    out[i] = scale * (rx * cp - y * sp) + centre[0] + move[0];
    out[i + 1] = scale * (rx * sp + y * cp) + centre[1] + move[1];
    out[i + 2] = scale * rz + centre[2] + move[2];
  }
  return out;
}

/** 双向最近距离。距离封顶，尾巴、耳朵和缺脚这类对不上的地方不会带偏结果。 */
function distance(a: Float64Array, b: Float64Array, cap: number): number {
  const best = new Float64Array(b.length / 3).fill(cap * cap);
  let sum = 0;
  for (let i = 0; i < a.length; i += 3) {
    let near = cap * cap;
    for (let j = 0, k = 0; j < b.length; j += 3, k++) {
      const x = a[i] - b[j], y = a[i + 1] - b[j + 1], z = a[i + 2] - b[j + 2], d = x * x + y * y + z * z;
      if (d < near) near = d;
      if (d < best[k]) best[k] = d;
    }
    sum += near;
  }
  return Math.sqrt((sum / (a.length / 3) + best.reduce((x, y) => x + y, 0) / best.length) / 2);
}

/** 从大致摆好的位置出发，把扫描贴到身体模型上。 */
export function alignToBody(points: ArrayLike<number>, body: Body): Alignment {
  const surface = body.meshes().filter(mesh => mesh.part !== "tail" && mesh.part !== "ear").flatMap(mesh => mesh.positions);
  const size = body.params.backLength, chest = body.ringAt(0.6).center;
  let now: Omit<Alignment, "error"> = { scale: 1, yaw: 0, pitch: 0, move: [0, 0, 0], centre: chest };
  let error = 0;
  const moves: ((v: typeof now, s: number) => typeof now)[] = [
    (v, s) => ({ ...v, scale: v.scale * (1 + 0.08 * s) }), (v, s) => ({ ...v, yaw: v.yaw + 0.12 * s }), (v, s) => ({ ...v, pitch: v.pitch + 0.08 * s }),
    ...[0, 1, 2].map(axis => (v: typeof now, s: number) => ({ ...v, move: v.move.map((m, i) => i === axis ? m + size * 0.08 * s : m) as Vec3 })),
  ];
  // 先用少量点粗调，再用密一些的点细调。点太疏时最近距离本身就有几厘米，大小会偏。
  for (const { scanned, modelled, cap, from, to } of [{ scanned: 400, modelled: 600, cap: 0.2, from: 1, to: 0.12 }, { scanned: 700, modelled: 3500, cap: 0.08, from: 0.25, to: 0.02 }]) {
    const scan = sample(points, scanned), model = sample(surface, modelled), score = (value: typeof now) => distance(transform(scan, value), model, size * cap);
    error = score(now);
    // 坐标搜索：每次试一个方向，没有改善就缩小步长。
    for (let step = from; step > to;) {
      let better = false;
      for (const change of moves) for (const sign of [1, -1]) {
        const next = change(now, step * sign), value = score(next);
        if (value < error - 1e-4) { now = next; error = value; better = true; break; }
      }
      if (!better) step /= 2;
    }
  }
  return { ...now, error };
}
