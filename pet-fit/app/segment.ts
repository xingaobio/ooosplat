import type { CompiledModel } from "@litertjs/core";
import { bounds, largestPart, refineByColour, type Mask } from "../core/silhouette";

// PASCAL VOC 类别。两类相加，因为模型常把小狗认成猫。
const CAT = 8, DOG = 12, CLASSES = 21, SIZE = 257;

interface Box { x: number; y: number; w: number; h: number }
let loading: Promise<CompiledModel> | undefined;

/** 运行时和模型都从应用自己的目录读取，照片不离开这台设备。第一次用到时才加载。 */
function network(): Promise<CompiledModel> {
  loading ??= (async () => {
    const { loadAndCompile, loadLiteRt } = await import("@litertjs/core"), folder = new URL("vision/", document.baseURI).href;
    await loadLiteRt(folder);
    return loadAndCompile(`${folder}deeplab_v3.tflite`, { accelerator: "wasm" });
  })();
  loading.catch(() => { loading = undefined; });
  return loading;
}

function pixels(source: CanvasImageSource, from: Box, width: number, height: number, to: Box = { x: 0, y: 0, w: width, h: height }): Uint8ClampedArray {
  const canvas = document.createElement("canvas"), context = canvas.getContext("2d", { willReadFrequently: true })!;
  canvas.width = width; canvas.height = height;
  context.fillStyle = "#7f7f7f";
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = "high";
  context.drawImage(source, from.x, from.y, from.w, from.h, to.x, to.y, to.w, to.h);
  return context.getImageData(0, 0, width, height).data;
}

/** 区域内每个像素是猫或狗的概率，输出 width × height。 */
async function score(model: CompiledModel, photo: HTMLCanvasElement, box: Box, width: number, height: number): Promise<Float32Array> {
  const { Tensor } = await import("@litertjs/core"), scale = SIZE / Math.max(box.w, box.h), w = box.w * scale, h = box.h * scale, left = (SIZE - w) / 2, top = (SIZE - h) / 2;
  const rgba = pixels(photo, box, SIZE, SIZE, { x: left, y: top, w, h }), values = new Float32Array(SIZE * SIZE * 3);
  for (let i = 0; i < SIZE * SIZE; i++) for (let c = 0; c < 3; c++) values[i * 3 + c] = rgba[i * 4 + c] / 127.5 - 1;
  const input = new Tensor(values, [1, SIZE, SIZE, 3]);
  let logits: Float32Array;
  try {
    const outputs = await model.run(input);
    logits = Float32Array.from(outputs[0].toTypedArray() as Float32Array);
    for (const output of outputs) output.delete();
  } finally { input.delete(); }
  const pet = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < pet.length; i++) {
    const row = logits.subarray(i * CLASSES, (i + 1) * CLASSES), peak = Math.max(...row);
    let sum = 0;
    for (const value of row) sum += Math.exp(value - peak);
    pet[i] = (Math.exp(row[CAT] - peak) + Math.exp(row[DOG] - peak)) / sum;
  }
  const out = new Float32Array(width * height), limit = (value: number) => Math.min(SIZE - 1, Math.max(0, value));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = limit(left + ((x + 0.5) / width) * w - 0.5), v = limit(top + ((y + 0.5) / height) * h - 0.5), x0 = Math.floor(u), y0 = Math.floor(v), x1 = limit(x0 + 1), y1 = limit(y0 + 1), a = u - x0, b = v - y0;
    out[y * width + x] = (pet[y0 * SIZE + x0] * (1 - a) + pet[y0 * SIZE + x1] * a) * (1 - b) + (pet[y1 * SIZE + x0] * (1 - a) + pet[y1 * SIZE + x1] * a) * b;
  }
  return out;
}

export interface Cutout { mask: Mask; rgba: Uint8ClampedArray; /** 蒙版像素相对原照片的比例 */ scale: number }

/** 抠出照片里的狗。没有看到时返回空。 */
export async function cutOutPet(image: HTMLImageElement): Promise<Cutout | undefined> {
  const scale = Math.min(1, 720 / Math.max(image.naturalWidth, image.naturalHeight)), width = Math.round(image.naturalWidth * scale), height = Math.round(image.naturalHeight * scale);
  const photo = document.createElement("canvas"), context = photo.getContext("2d", { willReadFrequently: true })!;
  photo.width = width; photo.height = height;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, width, height);
  const rgba = context.getImageData(0, 0, width, height).data, model = await network();
  const part = (values: Float32Array, w: number, h: number) => largestPart({ width: w, height: h, data: Uint8Array.from(values, value => Number(value > 0.5)) });
  const found = bounds(part(await score(model, photo, { x: 0, y: 0, w: width, h: height }, width, height), width, height));
  if (!found || found.area < width * height * 0.002) return undefined;

  // 放大到狗所在的区域再认一次，边缘会细很多。
  const pad = Math.round(Math.max(found.x1 - found.x0, found.y1 - found.y0) * 0.2), x = Math.max(0, found.x0 - pad), y = Math.max(0, found.y0 - pad), w = Math.min(width, found.x1 + pad + 1) - x, h = Math.min(height, found.y1 + pad + 1) - y;
  const rough = await score(model, photo, { x, y, w, h }, w, h), rgb = new Uint8ClampedArray(w * h * 3);
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) { const i = ((y + v) * width + x + u) * 4; for (let c = 0; c < 3; c++) rgb[(v * w + u) * 3 + c] = rgba[i + c]; }
  const cut = part(refineByColour(rgb, rough, w, h), w, h);
  if (!bounds(cut)) return undefined;
  const data = new Uint8Array(width * height);
  for (let v = 0; v < h; v++) data.set(cut.data.subarray(v * w, (v + 1) * w), (y + v) * width + x);
  return { mask: { width, height, data }, rgba, scale };
}
