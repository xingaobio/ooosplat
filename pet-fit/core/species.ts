import type { BodyParams, Species } from "./body";

export type { Species };
export const SPECIES: Record<Species, string> = { dog: "狗", cat: "猫" };

/** 只取各部位的大致比例，用来起步。实际大小由照片、扫描和软尺决定，不是品种标准。 */
export const TEMPLATES: Record<Species, BodyParams> = {
  dog: { backLength: 40, chestGirth: 54, waistGirth: 43, neckGirth: 34, height: 40, legGirth: 16, chestRatio: 0.78, neckAngle: 45 },
  cat: { backLength: 32, chestGirth: 34, waistGirth: 32, neckGirth: 22, height: 25, legGirth: 10, chestRatio: 0.84, neckAngle: 35 },
};
