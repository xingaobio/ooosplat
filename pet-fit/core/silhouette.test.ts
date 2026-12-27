import { describe, expect, it } from "vitest";
import { Body, CHEST_Q, NECK_Q, type Vec3 } from "./body";
import { PRESETS } from "./samples";
import { guessLandmarks, refineByColour, guidedFilter, JOINTS, largestPart, type Joints, type Mask } from "./silhouette";

/** 把身体模型正侧面投影成轮廓。每厘米 6 像素。 */
function silhouette(body: Body, flip = false): { mask: Mask; toPixel: (p: Vec3) => { x: number; y: number } } {
  const scale = 6, width = 1000, height = 720, data = new Uint8Array(width * height);
  const toPixel = (p: Vec3) => ({ x: flip ? width - (420 + p[0] * scale) : 420 + p[0] * scale, y: 690 - p[1] * scale });
  for (const { positions, indices } of body.meshes()) for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map(k => { const at = indices[i + k] * 3; return toPixel([positions[at], positions[at + 1], 0]); });
    const area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    if (Math.abs(area) < 1e-9) continue;
    for (let y = Math.ceil(Math.min(a.y, b.y, c.y)); y <= Math.max(a.y, b.y, c.y); y++) for (let x = Math.ceil(Math.min(a.x, b.x, c.x)); x <= Math.max(a.x, b.x, c.x); x++) {
      const u = ((x - a.x) * (c.y - a.y) - (y - a.y) * (c.x - a.x)) / area, v = ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)) / area;
      if (u >= 0 && v >= 0 && u + v <= 1 && x >= 0 && y >= 0 && x < width && y < height) data[y * width + x] = 1;
    }
  }
  return { mask: { width, height, data }, toPixel };
}

const gap = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe("轮廓标点", () => {
  it.each(PRESETS)("$name 的背长、胸深和颈宽接近真值", ({ body: params }) => {
    const body = new Body(params), { mask } = silhouette(body), found = guessLandmarks(mask)!;
    expect(found.facesRight).toBe(true);
    const p = found.points, ring = (q: number) => 2 * body.ringAt(q).halfUp * 6;
    const errors = [gap(p.neckBase, p.tailBase) / (params.backLength * 6), gap(p.chestTop, p.chestBottom) / ring(CHEST_Q), gap(p.neckTop, p.neckBottom) / ring(NECK_Q)].map(v => v - 1);
    for (const error of errors) expect(Math.abs(error)).toBeLessThan(0.12);
  });
  it("头朝左时左右对称", () => {
    const body = new Body(PRESETS[0].body), right = guessLandmarks(silhouette(body).mask)!, left = guessLandmarks(silhouette(body, true).mask)!;
    expect(left.facesRight).toBe(false);
    for (const key of Object.keys(right.points) as (keyof typeof right.points)[]) expect(gap({ x: 1000 - left.points[key].x, y: left.points[key].y }, right.points[key])).toBeLessThan(18);
  });
  /** 照着只看轮廓时的结果摆出关节点，再按需要挪动。 */
  const jointsOf = (params: Body["params"], move: Partial<Record<keyof Joints, [number, number]>> = {}): Joints => {
    const { points: p, frontPaw, rearPaw, crown, nose } = guessLandmarks(silhouette(new Body(params)).mask)!, eye = { x: (nose.x + crown.x) / 2, y: (nose.y + crown.y) / 2 }, long = frontPaw.x - p.tailBase.x;
    const leg = (paw: { x: number; y: number }, side: string, end: string) => ({ [`${side}Shoulder`]: { x: paw.x, y: paw.y - long * 0.4 }, [`${side}Elbow`]: { x: paw.x, y: paw.y - long * 0.2 }, [`${side}${end}Paw`]: paw });
    const all = { leftEye: eye, rightEye: eye, nose, neck: { x: (p.neckTop.x + p.neckBottom.x) / 2, y: (p.neckTop.y + p.neckBottom.y) / 2 }, tail: p.tailBase, ...leg(frontPaw, "left", "Front"), ...leg(frontPaw, "right", "Front"),
      ...Object.fromEntries(["left", "right"].flatMap(side => [[`${side}Hip`, { x: rearPaw.x, y: rearPaw.y - long * 0.4 }], [`${side}Knee`, { x: rearPaw.x, y: rearPaw.y - long * 0.2 }], [`${side}RearPaw`, rearPaw]])) } as Record<string, { x: number; y: number }>;
    return Object.fromEntries(JOINTS.map(name => [name, { x: all[name].x + (move[name]?.[0] ?? 0), y: all[name].y + (move[name]?.[1] ?? 0), sure: 1 }])) as Joints;
  };
  it.each(PRESETS)("$name 有关节点时，背长、胸深和颈宽也接近真值", ({ body: params }) => {
    const body = new Body(params), p = guessLandmarks(silhouette(body).mask, jointsOf(params))!, ring = (q: number) => 2 * body.ringAt(q).halfUp * 6;
    expect(p.sideOn).toBe(true);
    const errors = [gap(p.points.neckBase, p.points.tailBase) / (params.backLength * 6), gap(p.points.chestTop, p.points.chestBottom) / ring(CHEST_Q), gap(p.points.neckTop, p.points.neckBottom) / ring(NECK_Q)].map(v => v - 1);
    for (const error of errors) expect(Math.abs(error)).toBeLessThan(0.16);
  });
  it("左右腿朝同一边错开是斜着拍，一前一后是在走路", () => {
    const { body: params } = PRESETS[0], { mask } = silhouette(new Body(params));
    expect(guessLandmarks(mask, jointsOf(params, { leftShoulder: [70, 0], leftHip: [70, 0] }))!.sideOn).toBe(false);
    expect(guessLandmarks(mask, jointsOf(params, { leftShoulder: [40, 0], leftHip: [-40, 0] }))!.sideOn).toBe(true);
  });
  it("屁股被画面切掉时不标点", () => {
    const { body: params } = PRESETS[0], { mask } = silhouette(new Body(params)), joints = jointsOf(params), cut = Math.round(joints.tail.x), width = mask.width - cut;
    const data = Uint8Array.from({ length: width * mask.height }, (_, i) => mask.data[Math.floor(i / width) * mask.width + cut + i % width]);
    const moved = Object.fromEntries(Object.entries(joints).map(([name, joint]) => [name, { ...joint, x: joint.x - cut }])) as Joints;
    expect(guessLandmarks({ width, height: mask.height, data }, moved)).toBeUndefined();
  });
  it("坐着或看不清关节时不标点", () => {
    const { body: params } = PRESETS[0], { mask } = silhouette(new Body(params)), joints = jointsOf(params);
    expect(guessLandmarks(mask, jointsOf(params, { leftHip: [0, 400], rightHip: [0, 400] }))).toBeUndefined();
    expect(guessLandmarks(mask, { ...joints, tail: { ...joints.tail, sure: 0.1 } })).toBeUndefined();
  });
  it("空白或看不到腿的轮廓不乱标", () => {
    expect(guessLandmarks({ width: 100, height: 100, data: new Uint8Array(10000) })).toBeUndefined();
    expect(guessLandmarks({ width: 100, height: 100, data: new Uint8Array(10000).fill(1) })).toBeUndefined();
  });
});

it("只留最大的一块", () => {
  const data = new Uint8Array(30);
  data.fill(1, 0, 6); data[29] = 1;
  expect(largestPart({ width: 10, height: 3, data }).data.reduce((a, b) => a + b, 0)).toBe(6);
});

it("引导滤波把边缘移到照片的边缘", () => {
  const width = 40, height = 10, guide = new Float32Array(400).map((_, i) => i % width < 20 ? 0 : 1), rough = new Float32Array(400).map((_, i) => i % width < 17 ? 0 : 1);
  const row = guidedFilter(guide, rough, width, height, 8, 1e-4).slice(200, 240);
  expect(row[18]).toBeLessThan(0.5);
  expect(row[21]).toBeGreaterThan(0.9);
});

it("颜色把粗糙的轮廓拉回真正的边缘", () => {
  const width = 160, height = 120, rgb = new Uint8ClampedArray(width * height * 3), rough = new Float32Array(width * height), truth = (i: number) => Math.hypot((i % width) - 80, Math.floor(i / width) - 60) < 40;
  for (let i = 0; i < rough.length; i++) { const noise = ((i * 7919) % 31) - 15; rgb.set((truth(i) ? [150, 100, 60] : [90, 130, 80]).map(v => v + noise), i * 3); rough[i] = Number(Math.hypot((i % width) - 83, Math.floor(i / width) - 58) < 41); }
  const wrong = (values: Float32Array) => values.reduce((sum, value, i) => sum + Number(value > 0.5 !== truth(i)), 0);
  expect(wrong(refineByColour(rgb, rough, width, height))).toBeLessThan(wrong(rough) * 0.3);
});
