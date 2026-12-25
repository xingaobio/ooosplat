import { describe, expect, it } from "vitest";
import { analyseSide, measureScan, measureSide, sideMask } from "./analyse";
import { Body } from "./body";
import { PRESETS } from "./samples";
import { guessLandmarks } from "./silhouette";
import { TEMPLATES } from "./species";

/** 把模型表面当作扫描，再缩放到任意单位。 */
function cloud(body: Body, scale: number): number[] {
  const out: number[] = [];
  for (const { positions, columns } of body.meshes()) for (let i = 0; i + 3 * columns + 5 < positions.length; i += 3) for (let a = 0; a < 1; a += 0.25) for (let b = 0; b < 1; b += 0.5) {
    for (let k = 0; k < 3; k++) out.push(scale * ((positions[i + k] * (1 - a) + positions[i + 3 * columns + k] * a) * (1 - b) + (positions[i + 3 + k] * (1 - a) + positions[i + 3 * columns + 3 + k] * a) * b));
  }
  return out;
}

describe("没有尺度的扫描", () => {
  for (const { name, body: params } of [...PRESETS, { name: "猫", body: TEMPLATES.cat }]) it(`${name}：用背长换算后，各围度接近真实值`, () => {
    const { raw } = measureScan(cloud(new Body(params), 0.037), TEMPLATES[name === "猫" ? "cat" : "dog"]), cm = params.backLength / raw.back!;
    expect(Math.abs(raw.chest! * cm / params.chestGirth - 1)).toBeLessThan(0.08);
    expect(Math.abs(raw.neck! * cm / params.neckGirth - 1)).toBeLessThan(0.08);
    expect(Math.abs(raw.waist! * cm / params.waistGirth - 1)).toBeLessThan(0.08);
  });
});

it("所有长度随尺度等比变化", () => {
  const body = new Body(PRESETS[0].body), one = measureScan(cloud(body, 1), TEMPLATES.dog).raw, ten = measureScan(cloud(body, 10), TEMPLATES.dog).raw;
  expect(ten.chest! / one.chest!).toBeCloseTo(10, 3);
  expect(ten.back! / one.back!).toBeCloseTo(10, 3);
});

it("侧面标点给出肩高、胸深和腰围", () => {
  const { mask } = sideMask(cloud(new Body(PRESETS[0].body), 1)), found = guessLandmarks(mask)!;
  const raw = measureSide(found.points, found.ground, found.belly, TEMPLATES.dog);
  expect(raw.height).toBeGreaterThan(0);
  expect(raw.waist! / raw.chest!).toBeGreaterThan(0.5);
  expect(raw.waist! / raw.chest!).toBeLessThan(1.1);
});

it("站直的可信，比例离谱的不可信", () => {
  const { mask } = sideMask(cloud(new Body(PRESETS[0].body), 1));
  expect(analyseSide(mask, "dog")!.trusted).toBe(true);
  // 压扁到一半高，像趴着的狗。
  const flat = { width: mask.width, height: mask.height, data: Uint8Array.from(mask.data, (_, i) => { const y = Math.floor(i / mask.width) * 2; return y < mask.height ? mask.data[y * mask.width + (i % mask.width)] : 0; }) };
  expect(analyseSide(flat, "dog")?.trusted ?? false).toBe(false);
});

it("点稀疏时轮廓上的针眼不影响标点", () => {
  // 随机留下约 7000 个点，接近快速重建的密度。
  const params = PRESETS[0].body, all = cloud(new Body(params), 1), thin: number[] = [];
  let seed = 1;
  for (let i = 0; i < all.length; i += 3) { seed = (seed * 48271) % 2147483647; if (seed / 2147483647 < 21000 / all.length) thin.push(...all.slice(i, i + 3)); }
  const { raw, method } = measureScan(thin, TEMPLATES.dog);
  expect(method).toBe("landmarks");
  expect(Math.abs(raw.chest! / raw.back! / (params.chestGirth / params.backLength) - 1)).toBeLessThan(0.12);
});
