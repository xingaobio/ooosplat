import { describe, expect, it } from "vitest";
import { alignToBody } from "./align";
import { Body, CHEST_Q, NECK_Q, ellipseFromGirth, ellipsePerimeter } from "./body";
import { calibrateLoft, defaultLoft, manualEstimate, outerGirth, removeLoft, tapeEstimate } from "./coat";
import { garmentPatches, loftFactor, patchContains, patchMesh } from "./garment";
import { bodyPoints, fillBackground, photoMapping, shapeFromPhoto, thinPlate } from "./look";
import { recommendFor, resolveMeasurements } from "./measure";
import { measurePhotos } from "./photo";
import { PRESETS, SAMPLE_PRODUCTS } from "./samples";
import { facesForward, scanGirth } from "./scan";
import { CSV_HEADER, parseProductCsv, recommend } from "./sizing";

const lab = PRESETS[0].body;

describe("体型模型", () => {
  it.each(PRESETS)("$name 的模型上量出的尺寸等于参数", ({ body: params }) => {
    const body = new Body(params);
    expect(body.girthAt(CHEST_Q)).toBeCloseTo(params.chestGirth, 0);
    expect(Math.abs(body.girthAt(NECK_Q) - params.neckGirth)).toBeLessThan(0.1);
    expect(body.surface(1, 0)[0] - body.surface(0, 0)[0]).toBeCloseTo(params.backLength, 5);
    expect(body.surface(CHEST_Q, Math.PI)[1]).toBeGreaterThan(0);
  });
  it("表面外移 t 时围度增加约 2πt", () => {
    const body = new Body(lab);
    expect(body.girthAt(CHEST_Q, 1) - body.girthAt(CHEST_Q)).toBeCloseTo(2 * Math.PI, 1);
  });
  it("所有体型共用同一网格拓扑，顶点都是有限值", () => {
    const counts = PRESETS.map(({ body }) => new Body(body).meshes(-0.5).map(mesh => {
      expect(mesh.positions.every(Number.isFinite)).toBe(true);
      expect(Math.max(...mesh.indices)).toBeLessThan(mesh.positions.length / 3);
      return mesh.positions.length;
    }).join());
    expect(new Set(counts).size).toBe(1);
  });
  it("拒绝无效参数", () => expect(() => new Body({ ...lab, chestGirth: 0 })).toThrow());
  it("围度与椭圆可互相换算", () => {
    const { halfDepth, halfWidth } = ellipseFromGirth(70, 0.8);
    expect(ellipsePerimeter(halfDepth, halfWidth)).toBeCloseTo(70, 8);
  });
});

describe("毛发", () => {
  it("长毛的不确定度明显大于短毛", () => {
    const outer = { value: 90, sigma: 3.6, source: "photo" as const };
    expect(removeLoft(outer, defaultLoft("long")).sigma).toBeGreaterThan(1.8 * removeLoft(outer, defaultLoft("short")).sigma);
  });
  it("软尺校准后能还原胸围，并改善颈围", () => {
    const loft = 3.5, chest = { value: 77 + 2 * Math.PI * loft, sigma: 2, source: "photo" as const }, neck = { value: 45 + 2 * Math.PI * loft, sigma: 1.5, source: "photo" as const };
    const calibrated = calibrateLoft(chest, tapeEstimate(77));
    expect(removeLoft(chest, calibrated).value).toBeCloseTo(77, 6);
    expect(Math.abs(removeLoft(neck, calibrated).value - 45)).toBeLessThan(Math.abs(removeLoft(neck, defaultLoft("long")).value - 45));
  });
  it("扣除后不为正时报错", () => expect(() => removeLoft({ value: 5, sigma: 1, source: "photo" }, defaultLoft("long"))).toThrow());
});

describe("照片", () => {
  const p = (x: number, y: number) => ({ x: x * 10, y: y * 10 });
  const side = { cardA: p(0, 0), cardB: p(8.56, 0), neckBase: p(60, 10), tailBase: p(0, 10), chestTop: p(43, 10), chestBottom: p(43, 38), neckTop: p(65, 5), neckBottom: p(65, 20) };
  it("用卡片换算成厘米", () => {
    const top = { cardA: p(0, 0), cardB: p(8.56, 0), chestLeft: p(0, 0), chestRight: p(0, 21), neckLeft: p(0, 0), neckRight: p(0, 13) };
    const result = measurePhotos(side, top, 0.75);
    expect(result.back.value).toBeCloseTo(60, 6);
    expect(result.chest.value).toBeCloseTo(ellipsePerimeter(14, 10.5), 6);
  });
  it("没有俯视照时误差更大", () => expect(measurePhotos(side, undefined, 0.75).chest.sigma).toBeGreaterThan(outerGirth(28, 21, 0.75).sigma * 2));
  it("缺点或卡片太小时报错", () => {
    expect(() => measurePhotos({ ...side, neckTop: undefined }, undefined, 0.75)).toThrow("还缺 1 个点");
    expect(() => measurePhotos({ ...side, cardB: { x: 5, y: 0 } }, undefined, 0.75)).toThrow("太小");
  });
});

describe("扫描点云", () => {
  it("从带噪声和前腿的点云量出胸围", () => {
    const body = new Body(lab), points: number[] = [];
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 40000; i++) points.push(...body.surface(random(), random() * 2 * Math.PI, 0.5 + (random() - 0.5) * 0.4));
    for (let i = 0; i < 3000; i++) points.push(body.ringAt(CHEST_Q).center[0] + random() * 2, random() * 20, 8 + random() * 3);
    const expected = body.girthAt(CHEST_Q, 0.5);
    expect(Math.abs(scanGirth(points, body, CHEST_Q).value - expected) / expected).toBeLessThan(0.03);
  });
  it("能把大小、位置和角度都不对的扫描贴回身体", () => {
    const body = new Body(lab), points = body.meshes().filter(mesh => mesh.part !== "tail").flatMap(mesh => mesh.positions);
    const turn = 0.12, moved = points.map((_, i) => { const at = i - (i % 3), x = points[at] * 1.12, y = points[at + 1] * 1.12; return [x * Math.cos(turn) - y * Math.sin(turn) + 5, x * Math.sin(turn) + y * Math.cos(turn) - 4, points[at + 2] * 1.12 + 3][i % 3]; });
    const found = alignToBody(moved, body);
    expect(Math.abs(found.scale * 1.12 - 1)).toBeLessThan(0.03);
    expect(Math.abs(found.pitch + turn)).toBeLessThan(0.05);
    expect(found.error).toBeLessThan(3);
  });
  it("能发现前后放反的扫描", () => {
    const body = new Body(lab), points = body.meshes().flatMap(mesh => mesh.positions);
    expect(facesForward(points, body)).toBe(true);
    expect(facesForward(points.map((value, i) => i % 3 === 0 ? -value : value), body)).toBe(false);
  });
  it("脖子处的点太少时不加厚切片去凑", () => {
    const body = new Body(lab), points = Array.from({ length: 200 }, (_, i) => body.surface(NECK_Q + 0.17, (i / 200) * 2 * Math.PI)).flat();
    expect(() => scanGirth(points, body, NECK_Q, 1.5)).toThrow("太少");
    expect(scanGirth(points, body, NECK_Q).value).toBeGreaterThan(0);
  });
  it("没有对齐时拒绝给数", () => expect(() => scanGirth([500, 0, 0, 501, 0, 0], new Body(lab), CHEST_Q)).toThrow("对齐"));
});

describe("选码", () => {
  const harness = SAMPLE_PRODUCTS[0], body = (chest: number, neck: number) => ({ chest: tapeEstimate(chest), neck: tapeEstimate(neck), back: tapeEstimate(60) });
  it("明确落在一个尺码内时给出把握", () => expect(recommend(harness, body(76, 48))).toMatchObject({ status: "confident", best: { size: { size: "L" } } }));
  it("测量误差大时要求复核", () => expect(recommend(harness, { ...body(68, 44), chest: { value: 67, sigma: 8, source: "photo" } }).status).toBe("check"));
  it("超出全部尺码时不硬推荐", () => expect(recommend(harness, body(110, 70)).status).toBe("none"));
  it("胸围和颈围分属不同尺码时不硬推荐", () => expect(recommend(harness, body(76, 30)).status).toBe("none"));
  it("手动值比软尺值更不确定", () => expect(manualEstimate(70).sigma).toBeGreaterThan(tapeEstimate(70).sigma));
});

describe("商品表", () => {
  it("读取 CSV，留空表示不限制", () => {
    const [product] = parseProductCsv(`\uFEFF${CSV_HEADER}\nA1,"背心, 春款",harness,M,50,60,,,,,2\nA1,,harness,L,60,70,,,,,`);
    expect(product).toMatchObject({ name: "背心, 春款", sizes: [{ size: "M", ranges: { chest: [50, 60] }, strapWidth: 2 }, { size: "L", strapWidth: 2.5 }] });
    expect(product.sizes[0].ranges.neck).toBeUndefined();
  });
  it.each([["A1,x,shoe,M,50,60,,,,,", "类型"], ["A1,x,coat,M,60,50,,,,,", "范围无效"], ["A1,x,coat,M,50,,,,,,", "范围无效"], ["A1,x,coat,M,,,,,,,", "没有任何"]])("报告错误行 %s", (row, message) => expect(() => parseProductCsv(`${CSV_HEADER}\n${row}`)).toThrow(message));
  it("报告缺少的列", () => expect(() => parseProductCsv("name,size\nx,M")).toThrow("缺少列"));
});

describe("商品贴合", () => {
  it.each(SAMPLE_PRODUCTS)("$name 始终在身体外侧", product => {
    const body = new Body(lab);
    for (const patch of garmentPatches(product, product.sizes[2], body)) {
      expect(patch.offset).toBeGreaterThan(0);
      expect(patchMesh(patch, body).positions.every(Number.isFinite)).toBe(true);
    }
  });
  it("胸带覆盖整圈，背带只在背上", () => {
    const patches = garmentPatches(SAMPLE_PRODUCTS[0], SAMPLE_PRODUCTS[0].sizes[3], new Body(lab));
    expect(patchContains(patches[1], CHEST_Q, 5)).toBe(true);
    expect(patchContains(patches[2], 0.9, 2 * Math.PI - 0.01)).toBe(true);
    expect(patchContains(patches[2], 0.9, 1.5)).toBe(false);
  });
});

describe("测量汇总", () => {
  const input = { shape: lab, coat: "long" as const, manual: {}, tape: {}, outer: {} };
  const outer = { value: 98, sigma: 3, source: "photo" as const };
  it("软尺优先于照片，照片优先于手动", () => {
    expect(resolveMeasurements({ ...input, manual: { chest: true } }).measurements.chest.source).toBe("manual");
    expect(resolveMeasurements({ ...input, manual: { chest: true }, outer: { chest: outer } }).measurements.chest.source).toBe("photo");
    const taped = resolveMeasurements({ ...input, outer: { chest: outer }, tape: { chest: 76 } });
    expect(taped.measurements.chest).toMatchObject({ source: "tape", value: 76 });
    expect(taped.loft.calibrated).toBe(true);
    expect(taped.body.chestGirth).toBe(76);
  });
  it("长毛只有照片时要求软尺，且不给出有把握", () => {
    const precise = { value: 76 + 2 * Math.PI * 2.8, sigma: 0.1, source: "photo" as const };
    const result = resolveMeasurements({ ...input, outer: { chest: precise }, tape: { neck: 48, back: 60 } });
    expect(result.needsTape).toBe(true);
    expect(recommendFor(SAMPLE_PRODUCTS[0], result).status).not.toBe("confident");
    expect(resolveMeasurements({ ...input, outer: { chest: precise }, tape: { chest: 76 } }).needsTape).toBe(false);
  });
  it("示例体型不会给出有把握", () => expect(recommendFor(SAMPLE_PRODUCTS[0], resolveMeasurements(input))).toMatchObject({ example: true }));
  it("商品压住处毛发贴身，远处蓬松", () => {
    const patches = garmentPatches(SAMPLE_PRODUCTS[0], SAMPLE_PRODUCTS[0].sizes[3], new Body(lab));
    expect(loftFactor(patches, CHEST_Q, 2, 60)).toBe(0);
    expect(loftFactor(patches, 0.3, 2, 60)).toBe(1);
  });
});

describe("照片外观", () => {
  it("薄板样条经过所有对应点，纯缩放时处处准确", () => {
    const from = [[0, 0], [10, 0], [0, 10], [10, 10], [5, 3]].map(([x, y]) => ({ x, y })), map = thinPlate(from, from.map(p => ({ x: 3 * p.x + 1, y: 400 - 2 * p.y })));
    expect(map(7, 2).x).toBeCloseTo(22, 6);
    expect(map(7, 2).y).toBeCloseTo(396, 6);
    expect(() => thinPlate([from[0], from[0], from[1], from[2]], from.slice(0, 4))).toThrow("重合");
  });
  it("由照片比例还原体型，贴图坐标与标点一致", () => {
    const body = new Body(lab), mine = bodyPoints(body), pixel = (p: { x: number; y: number }) => ({ x: 400 + p.x * 5, y: 500 - p.y * 5 });
    const points = Object.fromEntries(Object.entries(mine).map(([name, p]) => [name, pixel(p)])) as typeof mine;
    const shape = shapeFromPhoto({ ...PRESETS[1].body, chestRatio: lab.chestRatio }, points, 500, 0.2);
    expect(shape.backLength).toBeCloseTo(lab.backLength, 0);
    expect(Math.abs(shape.chestGirth - lab.chestGirth)).toBeLessThan(1);
    expect(Math.abs(shape.height - lab.height)).toBeLessThan(1);
    const [u, v] = photoMapping(body, { rgba: new Uint8ClampedArray(), width: 800, height: 600, points })(mine.nose.x, mine.nose.y);
    expect(u).toBeCloseTo(points.nose.x / 800, 6);
    expect(v).toBeCloseTo(points.nose.y / 600, 6);
  });
  it("背景补成毛色，不留原来的背景", () => {
    const width = 32, height = 16, data = new Uint8Array(width * height), rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i++) { const inside = i % width > 8 && i % width < 24; data[i] = Number(inside); rgba.set(inside ? [200, 100, 50, 255] : [0, 255, 0, 255], i * 4); }
    const out = fillBackground(rgba, { width, height, data });
    for (let i = 0; i < data.length; i++) expect([...out.slice(i * 4, i * 4 + 3)]).toEqual([200, 100, 50]);
  });
});
