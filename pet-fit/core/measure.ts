import type { BodyParams } from "./body";
import { calibrateLoft, COATS, defaultLoft, exampleEstimate, manualEstimate, removeLoft, tapeEstimate, type CoatType, type Dimension, type Estimate, type Loft, type OuterGirth } from "./coat";
import { recommend, type Measurements, type Product, type Recommendation } from "./sizing";

/** 用户提供的全部测量。每个尺寸的优先级：软尺 > 照片或扫描 > 手动调整 > 示例体型。 */
export interface MeasurementInput {
  shape: BodyParams;
  coat: CoatType;
  manual: Partial<Record<Dimension, true>>;
  tape: Partial<Record<Dimension, number>>;
  outer: Partial<Record<"chest" | "neck", OuterGirth>>;
  back?: Estimate;
}

export interface MeasurementResult {
  measurements: Measurements;
  loft: Loft;
  body: BodyParams;
  /** 长毛或卷毛只有照片、没有软尺胸围，因此不能放心推荐 */
  needsTape: boolean;
}

const FIELD: Record<Dimension, "chestGirth" | "neckGirth" | "backLength"> = { chest: "chestGirth", neck: "neckGirth", back: "backLength" };

export function resolveMeasurements(input: MeasurementInput): MeasurementResult {
  const { tape, outer, manual, shape } = input;
  const loft = tape.chest !== undefined && outer.chest ? calibrateLoft(outer.chest, tapeEstimate(tape.chest)) : defaultLoft(input.coat);
  const one = (name: Dimension): Estimate => {
    const taped = tape[name];
    if (taped !== undefined) return tapeEstimate(taped);
    if (name === "back" ? input.back : outer[name]) return name === "back" ? input.back! : removeLoft(outer[name]!, loft);
    return (manual[name] ? manualEstimate : exampleEstimate)(shape[FIELD[name]]);
  };
  const measurements = { chest: one("chest"), neck: one("neck"), back: one("back") };
  const scale = measurements.chest.value / shape.chestGirth;
  return {
    measurements, loft,
    // 腰没有单独测量时跟着胸围等比变化。
    body: { ...shape, chestGirth: measurements.chest.value, neckGirth: measurements.neck.value, backLength: measurements.back.value, waistGirth: shape.waistGirth * scale },
    needsTape: COATS[input.coat].needsTape && tape.chest === undefined && Boolean(outer.chest || outer.neck),
  };
}

/** 选码结果。示例体型或未校准的长毛照片不会给出“有把握”。 */
export function recommendFor(product: Product, result: MeasurementResult): Recommendation & { example: boolean } {
  const found = recommend(product, result.measurements);
  const example = (Object.keys(found.best.size.ranges) as Dimension[]).some(name => result.measurements[name].source === "example");
  return { ...found, example, status: found.status === "confident" && (example || result.needsTape) ? "check" : found.status };
}
