import { CHEST_Q, NECK_Q, type Body } from "./body";
import type { Dimension } from "./coat";
import type { Product, ProductSize } from "./sizing";

/** 商品贴在躯干参数面上的一片。colour 指明由哪个尺寸决定松紧颜色。 */
export interface Patch { dimension: Dimension; from: (phi: number) => number; to: (phi: number) => number; phi: [number, number]; offset: number }

const TAU = Math.PI * 2;

export function garmentPatches(product: Product, size: ProductSize, body: Body): Patch[] {
  const { backLength, chestGirth, neckGirth } = body.params, half = size.strapWidth / 2, dq = half / backLength;
  const dqNeck = half / (neckGirth * 0.42), chestAngle = (half / chestGirth) * TAU;
  const slack = (dimension: Dimension, girth: number) => {
    const range = size.ranges[dimension];
    // 身体比商品最小围还小时，按多出的长度让商品离开身体。
    return 0.35 + (range ? Math.min(2.5, Math.max(0, range[0] - girth) / TAU) : 0);
  };
  const neckLoop: Patch = { dimension: "neck", from: () => NECK_Q - dqNeck, to: () => NECK_Q + dqNeck, phi: [0, TAU], offset: slack("neck", neckGirth) };
  if (product.type === "collar") return [neckLoop];
  const chestOffset = slack("chest", chestGirth);
  if (product.type === "harness") {
    // 颈圈落在颈根，背部靠后、胸前靠前。
    const collar = (phi: number) => 1.12 - 0.05 * Math.cos(phi);
    return [
      { dimension: "neck", from: phi => collar(phi) - dqNeck, to: phi => collar(phi) + dqNeck, phi: [0, TAU], offset: slack("neck", neckGirth) },
      { dimension: "chest", from: () => CHEST_Q - dq, to: () => CHEST_Q + dq, phi: [0, TAU], offset: chestOffset },
      { dimension: "chest", from: () => CHEST_Q, to: () => 1.07, phi: [-chestAngle * 1.6, chestAngle * 1.6], offset: chestOffset + 0.15 },
      { dimension: "chest", from: () => CHEST_Q, to: () => 1.17, phi: [Math.PI - chestAngle, Math.PI + chestAngle], offset: chestOffset + 0.15 },
    ];
  }
  const back = size.ranges.back, length = back ? (back[0] + back[1]) / 2 : backLength * 0.9;
  const tail = Math.max(0.02, 1 - length / backLength);
  // 后身在腹部留开口，胸前闭合。
  return [
    { dimension: "back", from: phi => Math.min(CHEST_Q - 0.08, tail + 0.3 * ((1 - Math.cos(phi)) / 2) ** 2), to: () => CHEST_Q - 0.08, phi: [-Math.PI * 0.74, Math.PI * 0.74], offset: chestOffset + 0.1 },
    { dimension: "chest", from: () => CHEST_Q - 0.08, to: () => 1, phi: [0, TAU], offset: chestOffset + 0.1 },
    { dimension: "neck", from: () => 1, to: () => NECK_Q - 0.08, phi: [0, TAU], offset: slack("neck", neckGirth) + 0.1 },
  ];
}

export function patchContains(patch: Patch, q: number, phi: number): boolean {
  let angle = phi;
  while (angle > patch.phi[1]) angle -= TAU;
  while (angle < patch.phi[0]) angle += TAU;
  return angle <= patch.phi[1] && q >= patch.from(angle) && q <= patch.to(angle);
}

/** 商品压住的地方毛发贴身，离边缘 2 厘米外恢复蓬松。返回 0（压实）到 1（蓬松）。 */
export function loftFactor(patches: Patch[], q: number, phi: number, backLength: number): number {
  let factor = 1;
  for (const patch of patches) {
    let angle = phi;
    while (angle > patch.phi[1]) angle -= TAU;
    while (angle < patch.phi[0]) angle += TAU;
    if (angle > patch.phi[1]) continue;
    const gap = Math.max(patch.from(angle) - q, q - patch.to(angle), 0) * backLength, t = Math.min(1, gap / 2);
    factor = Math.min(factor, t * t * (3 - 2 * t));
  }
  return factor;
}

export function patchMesh(patch: Patch, body: Body, thickness = 0.25): { positions: number[]; indices: number[] } {
  const positions: number[] = [], indices: number[] = [], nq = 14, np = 72;
  // 外层、内层和两条侧边共用一个闭合截面。
  for (let j = 0; j <= np; j++) {
    const phi = patch.phi[0] + ((patch.phi[1] - patch.phi[0]) * j) / np, a = patch.from(phi), b = patch.to(phi);
    for (let i = 0; i <= nq; i++) positions.push(...body.surface(a + ((b - a) * i) / nq, phi, patch.offset + thickness));
    for (let i = nq; i >= 0; i--) positions.push(...body.surface(a + ((b - a) * i) / nq, phi, patch.offset));
  }
  const n = 2 * (nq + 1);
  for (let j = 0; j < np; j++) for (let i = 0; i < n; i++) {
    const a = j * n + i, b = j * n + ((i + 1) % n), c = a + n, d = b + n;
    indices.push(a, c, b, b, c, d);
  }
  return { positions, indices };
}
