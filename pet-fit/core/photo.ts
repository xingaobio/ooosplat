import type { Estimate } from "./coat";
import { outerGirth, type OuterGirth } from "./coat";

export interface Point { x: number; y: number }
/** ISO/IEC 7810 ID-1 卡片（身份证、银行卡）的长边。 */
export const CARD_LONG_EDGE_CM = 8.56;
export const SIDE_POINTS = ["cardA", "cardB", "neckBase", "tailBase", "chestTop", "chestBottom", "neckTop", "neckBottom"] as const;
export const TOP_POINTS = ["cardA", "cardB", "chestLeft", "chestRight", "neckLeft", "neckRight"] as const;
export type SidePoint = (typeof SIDE_POINTS)[number];
export type TopPoint = (typeof TOP_POINTS)[number];

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

function centimetresPerPixel(points: Partial<Record<"cardA" | "cardB", Point>>): number {
  if (!points.cardA || !points.cardB) throw new Error("请先标出卡片长边的两端");
  const pixels = distance(points.cardA, points.cardB);
  if (pixels < 20) throw new Error("照片里的卡片太小，请靠近一些重拍");
  return CARD_LONG_EDGE_CM / pixels;
}

export interface PhotoResult { back: Estimate; chest: OuterGirth; neck: OuterGirth }

/** 照片点坐标使用原图像素。卡片需贴在身体同一平面，否则会有透视误差。 */
export function measurePhotos(side: Partial<Record<SidePoint, Point>>, top: Partial<Record<TopPoint, Point>> | undefined, chestRatio: number): PhotoResult {
  const missing = SIDE_POINTS.filter(name => !side[name]);
  if (missing.length) throw new Error(`侧面照还缺 ${missing.length} 个点`);
  const s = side as Record<SidePoint, Point>, scale = centimetresPerPixel(s);
  let chestWidth: number | undefined, neckWidth: number | undefined;
  if (top && TOP_POINTS.every(name => top[name])) {
    const t = top as Record<TopPoint, Point>, topScale = centimetresPerPixel(t);
    chestWidth = distance(t.chestLeft, t.chestRight) * topScale;
    neckWidth = distance(t.neckLeft, t.neckRight) * topScale;
  }
  const back = distance(s.neckBase, s.tailBase) * scale;
  return {
    back: { value: back, sigma: back * 0.04, source: "photo" },
    chest: outerGirth(distance(s.chestTop, s.chestBottom) * scale, chestWidth, chestRatio),
    neck: outerGirth(distance(s.neckTop, s.neckBottom) * scale, neckWidth, 0.88),
  };
}
