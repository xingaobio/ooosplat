import { ellipsePerimeter } from "./body";

/** 毛发三层：皮肤面 → 压实面（软尺、胸背）→ 蓬松外表面（相机）。厚度单位厘米。 */
export type CoatType = "short" | "double" | "long" | "curly";
export interface Coat { label: string; /** 皮肤到压实面 */ compressed: number; /** 压实面到蓬松外表面 */ loft: number; /** loft 的不确定度 */ loftSigma: number; needsTape: boolean }

/** 初始经验值，尚未用真狗校准。拿到实测数据后应替换。 */
export const COATS: Record<CoatType, Coat> = {
  short: { label: "短毛", compressed: 0.2, loft: 0.3, loftSigma: 0.15, needsTape: false },
  double: { label: "双层毛", compressed: 0.7, loft: 1.6, loftSigma: 0.6, needsTape: false },
  long: { label: "长毛", compressed: 0.8, loft: 2.8, loftSigma: 1.1, needsTape: true },
  curly: { label: "卷毛", compressed: 0.7, loft: 2.0, loftSigma: 0.9, needsTape: true },
};

export type Source = "example" | "manual" | "photo" | "scan" | "tape";
export interface Estimate { value: number; /** 一个标准差 */ sigma: number; source: Source }
export type Dimension = "chest" | "neck" | "back";

export const tapeEstimate = (value: number): Estimate => ({ value, sigma: Math.max(0.5, value * 0.015), source: "tape" });
export const manualEstimate = (value: number): Estimate => ({ value, sigma: value * 0.05, source: "manual" });
export const exampleEstimate = (value: number): Estimate => ({ value, sigma: value * 0.12, source: "example" });

export interface OuterGirth { value: number; sigma: number; source: "photo" | "scan" }

/** 由深度和宽度估算蓬松外围。没有宽度照片时用体型比例推算，误差更大。 */
export function outerGirth(depth: number, width: number | undefined, assumedRatio: number): OuterGirth {
  const value = ellipsePerimeter(depth / 2, (width ?? depth * assumedRatio) / 2);
  return { value, sigma: value * (width === undefined ? 0.09 : 0.04), source: "photo" };
}

export interface Loft { value: number; sigma: number; calibrated: boolean }
export const defaultLoft = (type: CoatType): Loft => ({ value: COATS[type].loft, sigma: COATS[type].loftSigma, calibrated: false });

/** 用一次软尺胸围反推这只狗的蓬松厚度。 */
export function calibrateLoft(outer: OuterGirth, tape: Estimate): Loft {
  return { value: Math.min(8, Math.max(0, (outer.value - tape.value) / (2 * Math.PI))), sigma: Math.hypot(outer.sigma, tape.sigma) / (2 * Math.PI), calibrated: true };
}

/** 蓬松外围 → 软尺围度。厚度误差会放大 2π 倍。 */
export function removeLoft(outer: OuterGirth, loft: Loft): Estimate {
  const value = outer.value - 2 * Math.PI * loft.value;
  if (value <= 0) throw new RangeError("扣除毛厚后围度不是正数，请检查标点或毛发类型");
  return { value, sigma: Math.hypot(outer.sigma, 2 * Math.PI * loft.sigma), source: outer.source };
}
