import type { BodyParams } from "./body";
import type { CoatType } from "./coat";
import type { Product } from "./sizing";

/** 示例体型，用来起步，不是品种标准。 */
export const PRESETS: { id: string; name: string; coat: CoatType; colour: string; body: BodyParams }[] = [
  { id: "labrador", name: "拉布拉多", coat: "short", colour: "#c9a26b", body: { backLength: 60, chestGirth: 78, waistGirth: 62, neckGirth: 46, height: 57, legGirth: 24, chestRatio: 0.75, neckAngle: 42 } },
  { id: "corgi", name: "柯基", coat: "double", colour: "#c57f42", body: { backLength: 42, chestGirth: 58, waistGirth: 48, neckGirth: 37, height: 29, legGirth: 16, chestRatio: 0.82, neckAngle: 45 } },
  { id: "shiba", name: "柴犬", coat: "double", colour: "#c98a4b", body: { backLength: 38, chestGirth: 54, waistGirth: 43, neckGirth: 35, height: 39, legGirth: 16, chestRatio: 0.76, neckAngle: 48 } },
  { id: "frenchie", name: "法斗", coat: "short", colour: "#8b7a6b", body: { backLength: 34, chestGirth: 58, waistGirth: 46, neckGirth: 40, height: 31, legGirth: 18, chestRatio: 0.95, neckAngle: 35 } },
  { id: "poodle", name: "泰迪", coat: "curly", colour: "#9a5f3c", body: { backLength: 30, chestGirth: 38, waistGirth: 31, neckGirth: 24, height: 28, legGirth: 11, chestRatio: 0.78, neckAngle: 55 } },
  { id: "golden", name: "金毛", coat: "long", colour: "#d3a055", body: { backLength: 60, chestGirth: 77, waistGirth: 62, neckGirth: 45, height: 57, legGirth: 24, chestRatio: 0.75, neckAngle: 42 } },
];

/** 示例尺码，不是真实商品数据。 */
export const SAMPLE_PRODUCTS: Product[] = [
  { id: "sample-harness", name: "示例胸背", type: "harness", sizes: [
    { size: "XS", ranges: { chest: [32, 42], neck: [20, 28] }, strapWidth: 1.5 },
    { size: "S", ranges: { chest: [40, 54], neck: [27, 36] }, strapWidth: 2 },
    { size: "M", ranges: { chest: [52, 68], neck: [34, 44] }, strapWidth: 2.5 },
    { size: "L", ranges: { chest: [66, 86], neck: [42, 56] }, strapWidth: 3 },
  ] },
  { id: "sample-coat", name: "示例衣服", type: "coat", sizes: [
    { size: "S", ranges: { chest: [34, 42], neck: [22, 28], back: [26, 32] }, strapWidth: 2 },
    { size: "M", ranges: { chest: [42, 52], neck: [27, 34], back: [31, 38] }, strapWidth: 2 },
    { size: "L", ranges: { chest: [51, 63], neck: [33, 42], back: [35, 46] }, strapWidth: 2 },
    { size: "XL", ranges: { chest: [62, 75], neck: [40, 48], back: [45, 57] }, strapWidth: 2 },
    { size: "2XL", ranges: { chest: [74, 88], neck: [44, 55], back: [55, 68] }, strapWidth: 2 },
  ] },
  { id: "sample-collar", name: "示例项圈", type: "collar", sizes: [
    { size: "S", ranges: { neck: [20, 30] }, strapWidth: 1.5 },
    { size: "M", ranges: { neck: [28, 40] }, strapWidth: 2 },
    { size: "L", ranges: { neck: [38, 55] }, strapWidth: 2.5 },
  ] },
];
