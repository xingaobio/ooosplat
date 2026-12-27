/**
 * 自有的参数化狗体模型。单位：厘米。坐标：x 朝头，y 朝上，z 朝狗的右侧。
 * 所有围度都定义在“压实面”，也就是软尺贴身量到的那一层。
 * 不依赖 SMAL 等限制商用的模型。
 */
export interface BodyParams {
  backLength: number;
  chestGirth: number;
  waistGirth: number;
  neckGirth: number;
  /** 肩高 */
  height: number;
  legGirth: number;
  /** 胸部宽 / 深 */
  chestRatio: number;
  /** 脖子抬起角度（度） */
  neckAngle: number;
}

export type Species = "dog" | "cat";
export type Vec3 = [number, number, number];
export interface Ring { center: Vec3; up: Vec3; halfUp: number; halfSide: number }
export type Part = "trunk" | "head" | "leg" | "tail" | "ear";
export interface Mesh { positions: number[]; indices: number[]; part: Part; /** trunk 顶点的 (q, φ)，其他部位为空 */ surface: number[]; /** 每圈的顶点数，首尾两点重合 */ columns: number; /** 毛发贴图坐标，单位厘米 */ uvs: number[] }
/** 沿法线外移的厚度，可随躯干位置变化 */
export type Offset = number | ((q: number, phi: number) => number);

/** 躯干参数 q：0 尾根，1 颈根，2 头部连接处。 */
export const CHEST_Q = 0.72;
export const NECK_Q = 1.3;
const STEP = 0.01;

/** Ramanujan 椭圆周长近似。 */
export function ellipsePerimeter(a: number, b: number): number {
  const h = ((a - b) / (a + b)) ** 2;
  return Math.PI * (a + b) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
}

/** 已知周长和宽深比，求半深和半宽。 */
export function ellipseFromGirth(girth: number, ratio: number): { halfDepth: number; halfWidth: number } {
  const halfDepth = girth / ellipsePerimeter(1, ratio);
  return { halfDepth, halfWidth: halfDepth * ratio };
}

function curve(knots: [number, number][], q: number): number {
  if (q <= knots[0][0]) return knots[0][1];
  for (let i = 1; i < knots.length; i++) {
    const [x1, y1] = knots[i], [x0, y0] = knots[i - 1];
    if (q <= x1) {
      const t = (q - x0) / (x1 - x0);
      return y0 + (y1 - y0) * t * t * (3 - 2 * t);
    }
  }
  return knots[knots.length - 1][1];
}

export class Body {
  readonly rings: Ring[] = [];
  constructor(readonly params: BodyParams, readonly species: Species = "dog") {
    for (const [key, value] of Object.entries(params)) {
      if (!Number.isFinite(value) || (key !== "neckAngle" && value <= 0)) throw new RangeError(`无效的体型参数 ${key}: ${value}`);
    }
    const { backLength: L, chestGirth: C, waistGirth: W, neckGirth: N, height: H, chestRatio } = params;
    const girth: [number, number][] = [[0, W * 0.8], [0.14, W * 1.04], [0.4, W], [CHEST_Q, C], [0.88, C * 0.96], [1, Math.min(C * 0.84, N * 1.35)], [NECK_Q, N], [2, N * 0.9]];
    const ratio: [number, number][] = [[0, 0.85], [0.4, (chestRatio + 0.85) / 2], [CHEST_Q, chestRatio], [1, 0.82], [NECK_Q, 0.88], [2, 0.92]];
    const neckLength = N * 0.42;
    let x = -L / 2, y = 0;
    for (let i = 0; i <= Math.round(2 / STEP); i++) {
      const q = i * STEP;
      const { halfDepth, halfWidth } = ellipseFromGirth(curve(girth, q), curve(ratio, q));
      const angle = (params.neckAngle * Math.PI / 180) * curve([[1, 0], [1.4, 1]], q);
      if (q <= 1 + 1e-9) {
        x = -L / 2 + q * L;
        const top = H * curve([[0, 0.97], [0.3, 0.99], [0.85, 1]], q);
        y = top - halfDepth;
      } else {
        x += Math.cos(angle) * neckLength * STEP;
        y += Math.sin(angle) * neckLength * STEP;
      }
      this.rings.push({ center: [x, y, 0], up: [-Math.sin(angle), Math.cos(angle), 0], halfUp: halfDepth, halfSide: halfWidth });
    }
  }

  ringAt(q: number): Ring {
    const f = Math.min(Math.max(q / STEP, 0), this.rings.length - 1), i = Math.floor(f), t = f - i;
    const a = this.rings[i], b = this.rings[Math.min(i + 1, this.rings.length - 1)];
    const mix = (m: number, n: number) => m + (n - m) * t;
    const mix3 = (m: Vec3, n: Vec3): Vec3 => [mix(m[0], n[0]), mix(m[1], n[1]), mix(m[2], n[2])];
    return { center: mix3(a.center, b.center), up: mix3(a.up, b.up), halfUp: mix(a.halfUp, b.halfUp), halfSide: mix(a.halfSide, b.halfSide) };
  }

  /** 躯干表面点；φ=0 是背，φ=π 是腹。offset 沿表面外移。 */
  surface(q: number, phi: number, offset = 0): Vec3 { return ringPoint(this.ringAt(q), phi, offset); }

  /** 沿表面真实量一圈，而不是直接返回输入参数。 */
  girthAt(q: number, offset = 0, segments = 256): number {
    let sum = 0, previous = this.surface(q, 0, offset);
    for (let i = 1; i <= segments; i++) {
      const point = this.surface(q, (i / segments) * 2 * Math.PI, offset);
      sum += Math.hypot(point[0] - previous[0], point[1] - previous[1], point[2] - previous[2]);
      previous = point;
    }
    return sum;
  }

  meshes(trunkOffset: Offset = 0): Mesh[] {
    const offset = typeof trunkOffset === "number" ? trunkOffset : trunkOffset(2, 0);
    const { neckGirth: N, height: H, legGirth: G, backLength: L } = this.params;
    const r = N / (2 * Math.PI), out: Mesh[] = [];
    // 躯干和脖子，两端用收缩的圈封口。
    const qs: number[] = [], shrink: number[] = [];
    for (let i = 5; i > 0; i--) { qs.push(0); shrink.push(-i / 5); }
    for (let i = 0; i <= 120; i++) { qs.push(i / 60); shrink.push(0); }
    out.push(tube(qs.map((q, i) => {
      const ring = this.ringAt(q), s = shrink[i];
      if (!s) return ring;
      const k = Math.sqrt(Math.max(0, 1 - s * s));
      return { ...ring, center: [ring.center[0] + s * ring.halfUp * 0.55, ring.center[1], 0], halfUp: Math.max(ring.halfUp * k, 0.01), halfSide: Math.max(ring.halfSide * k, 0.01) };
    }), "trunk", trunkOffset, qs, 64));

    // 头
    const end = this.ringAt(2), pitch = -0.18, dir: Vec3 = [Math.cos(pitch), Math.sin(pitch), 0], up: Vec3 = [-dir[1], dir[0], 0];
    const base: Vec3 = [end.center[0] - r * 0.35, end.center[1] + r * 0.45, 0], HL = N * 0.52;
    const profile: [number, number, number, number][] = this.species === "cat" ? [[-0.12, 0.05, 0.05, 0], [-0.08, 0.7, 0.7, 0], [0.04, 1.08, 1.1, 0], [0.24, 1.2, 1.22, 0], [0.42, 1.1, 1.12, -0.04], [0.56, 0.86, 0.86, -0.16], [0.66, 0.6, 0.62, -0.26], [0.73, 0.4, 0.44, -0.28], [0.76, 0.04, 0.04, -0.28]] : [[-0.12, 0.05, 0.05, 0], [-0.08, 0.7, 0.68, 0], [0.04, 1.08, 1.05, 0], [0.22, 1.2, 1.14, 0], [0.4, 1.08, 1, -0.05], [0.52, 0.76, 0.72, -0.28], [0.68, 0.6, 0.58, -0.4], [0.88, 0.52, 0.52, -0.44], [0.97, 0.38, 0.4, -0.42], [1, 0.04, 0.04, -0.4]];
    out.push(tube(profile.map(([t, a, b, dy]) => ({ center: [base[0] + dir[0] * t * HL + up[0] * dy * r, base[1] + dir[1] * t * HL + up[1] * dy * r, 0], up, halfUp: a * r, halfSide: b * r })), "head", offset * 0.3));

    // 耳朵、四肢、尾巴
    const chest = this.ringAt(0.84), hip = this.ringAt(0.1);
    for (const side of [-1, 1]) {
      const root: Vec3 = [base[0] + dir[0] * HL * 0.1 + up[0] * r, base[1] + dir[1] * HL * 0.1 + up[1] * r * 0.95, side * r * 0.6];
      out.push(tube([[0, 0.42], [0.35, 0.5], [0.7, 0.34], [0.95, 0.1], [1, 0.01]].map(([t, w]) => ({ center: [root[0] - t * r * 0.35, root[1] + t * r * 1.15 - r * 0.1, root[2] + side * t * r * 0.42] as Vec3, up: [1, 0, 0] as Vec3, side: [0, 0.35 * -side, 0.94] as Vec3, halfUp: w * r, halfSide: w * r * 0.32 })), "ear", 0));
      const lr = G / (2 * Math.PI), fz = side * chest.halfSide * 0.62, fx = chest.center[0], fy = chest.center[1] - chest.halfUp * 0.2;
      out.push(leg([[fx - lr * 0.2, fy, fz, 1.25], [fx, fy * 0.72, fz, 1], [fx + lr * 0.1, fy * 0.42, fz, 0.72], [fx, fy * 0.16, fz, 0.6], [fx + lr * 0.25, lr * 0.62, fz, 0.8], [fx + lr * 0.35, lr * 0.05, fz, 0.72]], lr, offset * 0.3));
      const hz = side * hip.halfSide * 0.62, hx = hip.center[0], hy = hip.center[1] - hip.halfUp * 0.05;
      out.push(leg([[hx, hy, hz, 1.7], [hx + lr * 0.5, hy * 0.72, hz, 1.45], [hx - lr * 0.3, hy * 0.45, hz, 0.85], [hx - lr * 1.2, hy * 0.28, hz, 0.58], [hx - lr * 0.95, lr * 0.62, hz, 0.75], [hx - lr * 0.75, lr * 0.05, hz, 0.7]], lr, offset * 0.3));
    }
    const tail = this.ringAt(0), cat = this.species === "cat", tr = Math.max(H, L) * (cat ? 0.036 : 0.028), long = cat ? 1.7 : 1, taper = cat ? 0.35 : 0.9;
    out.push(tube(Array.from({ length: 13 }, (_, i) => {
      const t = i / 12, a = 0.35 + t * 1.5;
      return { center: [tail.center[0] - tail.halfUp * 0.4 - (Math.sin(a) * L * 0.2 * t + t * L * 0.06) * long, tail.center[1] + tail.halfUp * 0.55 + t * t * L * 0.24, 0] as Vec3, up: [Math.sin(a), Math.cos(a), 0] as Vec3, halfUp: tr * (1.15 - t * taper) + 0.02, halfSide: tr * (1.15 - t * taper) + 0.02 };
    }), "tail", offset * 0.3));
    return out;
  }

  /** 眼睛和鼻子的位置，只用于展示。 */
  face(): { eyes: [Vec3, Vec3]; nose: Vec3; radius: number } {
    const r = this.params.neckGirth / (2 * Math.PI), HL = this.params.neckGirth * 0.52, end = this.ringAt(2), pitch = -0.18;
    const at = (t: number, dy: number, z: number): Vec3 => [end.center[0] - r * 0.35 + Math.cos(pitch) * t * HL - Math.sin(pitch) * dy * r, end.center[1] + r * 0.45 + Math.sin(pitch) * t * HL + Math.cos(pitch) * dy * r, z];
    return { eyes: (this.species === "cat" ? [at(0.6, 0.3, -r * 0.5), at(0.6, 0.3, r * 0.5)] : [at(0.45, 0.42, -r * 0.62), at(0.45, 0.42, r * 0.62)]) as [Vec3, Vec3], nose: this.species === "cat" ? at(0.75, -0.16, 0) : at(0.985, -0.22, 0), radius: r * (this.species === "cat" ? 0.11 : 0.15) };
  }
}

type TubeRing = Ring & { side?: Vec3 };

function ringPoint(ring: TubeRing, phi: number, offset = 0): Vec3 {
  const c = Math.cos(phi), s = Math.sin(phi), side = ring.side ?? [0, 0, 1];
  let nu = c * ring.halfSide, ns = s * ring.halfUp;
  const n = Math.hypot(nu, ns) || 1;
  nu /= n; ns /= n;
  const u = Math.max(Math.abs(c * ring.halfUp + nu * offset), 0) * Math.sign(c * ring.halfUp), v = s * ring.halfSide + ns * offset;
  return [0, 1, 2].map(i => ring.center[i] + ring.up[i] * u + side[i] * v) as Vec3;
}

function tube(rings: TubeRing[], part: Part, offset: Offset, qs?: number[], segments = 40): Mesh {
  const positions: number[] = [], indices: number[] = [], surface: number[] = [], uvs: number[] = [];
  const girth = Math.max(4, Math.round(Math.max(...rings.map(ring => ellipsePerimeter(ring.halfUp, ring.halfSide)))));
  let length = 0;
  rings.forEach((ring, i) => {
    // 封口圈半径很小，外移量要随之收缩，否则端面会张开。
    const biggest = Math.max(ring.halfUp, ring.halfSide), before = rings[i - 1]?.center ?? ring.center;
    length += Math.hypot(ring.center[0] - before[0], ring.center[1] - before[1], ring.center[2] - before[2]);
    for (let j = 0; j <= segments; j++) {
      const phi = (j / segments) * 2 * Math.PI;
      const thickness = typeof offset === "number" ? offset : offset(qs?.[i] ?? 0, phi);
      positions.push(...ringPoint(ring, phi, thickness * Math.min(1, biggest / Math.max(Math.abs(thickness) * 2, 0.1))));
      uvs.push((j / segments) * girth, length);
      if (qs) surface.push(qs[i], phi);
    }
  });
  const n = segments + 1;
  for (let i = 0; i < rings.length - 1; i++) for (let j = 0; j < segments; j++) {
    const a = i * n + j, b = a + 1, c = a + n, d = c + 1;
    indices.push(a, b, c, b, d, c);
  }
  return { positions, indices, part, surface, columns: n, uvs };
}

function leg(points: [number, number, number, number][], radius: number, offset: number): Mesh {
  const rings: TubeRing[] = [];
  for (let i = 0; i <= 20; i++) {
    const f = (i / 20) * (points.length - 1), k = Math.min(Math.floor(f), points.length - 2), t = f - k, s = t * t * (3 - 2 * t);
    const v = [0, 1, 2, 3].map(j => points[k][j] + (points[k + 1][j] - points[k][j]) * (j === 1 ? t : s));
    rings.push({ center: [v[0], v[1], v[2]], up: [1, 0, 0], halfUp: v[3] * radius, halfSide: v[3] * radius * 0.86 });
  }
  const last = rings[rings.length - 1];
  rings.push({ ...last, halfUp: 0.01, halfSide: 0.01 });
  return tube(rings, "leg", offset, undefined, 20);
}
