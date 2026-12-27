import { type Body } from "./body";
import type { OuterGirth } from "./coat";

/**
 * 从已对齐、已换算成厘米的点云（如高斯泼溅中心）量躯干某处的外围。
 * thickest 是切片半厚的上限：脖子短，切厚了会把头和肩算进去。
 * 取一片薄切片，按角度取稳健外缘，再求凸包周长。
 */
export function scanGirth(points: ArrayLike<number>, body: Body, q: number, thickest = 4): OuterGirth {
  // 点少的模型逐步加厚切片，误差也相应放大。
  for (const [halfThickness, extra] of [[1.5, 0], [2.5, 0.015], [4, 0.03]]) {
    if (halfThickness > thickest) break;
    const outer = slice(points, body, q, halfThickness);
    if (outer) return { ...outer, sigma: Math.hypot(outer.sigma, outer.value * extra) };
  }
  throw new Error("这一圈的点太少，请先把扫描模型和身体模型对齐");
}

function slice(points: ArrayLike<number>, body: Body, q: number, halfThickness: number): OuterGirth | undefined {
  const ring = body.ringAt(q), axis = [ring.up[1], -ring.up[0]], bins: number[][] = Array.from({ length: 48 }, () => []);
  for (let i = 0; i + 2 < points.length; i += 3) {
    const dx = points[i] - ring.center[0], dy = points[i + 1] - ring.center[1], z = points[i + 2];
    if (Math.abs(dx * axis[0] + dy * axis[1]) > halfThickness) continue;
    const u = dx * ring.up[0] + dy * ring.up[1], scaled = Math.hypot(u / ring.halfUp, z / ring.halfSide);
    // 只看模型表面附近，排除前腿、地面和漂浮点。
    if (scaled < 0.5 || scaled > 1.6) continue;
    const angle = Math.atan2(z, u) + Math.PI;
    bins[Math.min(47, Math.floor((angle / (2 * Math.PI)) * 48))].push(Math.hypot(u, z));
  }
  const outline: [number, number][] = [];
  bins.forEach((radii, i) => {
    if (radii.length < 3) return;
    radii.sort((a, b) => a - b);
    const r = radii[Math.floor((radii.length - 1) * 0.9)], angle = ((i + 0.5) / 48) * 2 * Math.PI;
    outline.push([r * Math.cos(angle), r * Math.sin(angle)]);
  });
  const coverage = outline.length / 48;
  if (coverage < 0.7) return undefined;
  const value = hullPerimeter(outline);
  return { value, sigma: value * (0.03 + (1 - coverage) * 0.1), source: "scan" };
}

/** 背线以上的点（头和脖子）是否主要在身体前半边。用来发现前后放反的扫描。 */
export function facesForward(points: ArrayLike<number>, body: Body): boolean {
  let front = 0, rear = 0;
  for (let i = 0; i + 2 < points.length; i += 3) {
    if (points[i + 1] < body.params.height * 1.08) continue;
    if (points[i] > 0) front++; else rear++;
  }
  return front >= rear;
}

function hullPerimeter(points: [number, number][]): number {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: [number, number][]) => {
    const out: [number, number][] = [];
    for (const p of list) { while (out.length > 1 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop(); out.push(p); }
    return out.slice(0, -1);
  };
  const hull = [...half(sorted), ...half(sorted.reverse())];
  return hull.reduce((sum, p, i) => { const n = hull[(i + 1) % hull.length]; return sum + Math.hypot(p[0] - n[0], p[1] - n[1]); }, 0);
}
