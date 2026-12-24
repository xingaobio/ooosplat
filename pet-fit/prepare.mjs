// 准备浏览器里抠图要用的文件：LiteRT 运行时来自 node_modules，模型按哈希下载一次。
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), out = path.join(root, ".cache/pet-fit-public/vision");
const MODEL = "https://storage.googleapis.com/mediapipe-models/image_segmenter/deeplab_v3/float32/latest/deeplab_v3.tflite";
const SHA256 = "ff36e24d40547fe9e645e2f4e8745d1876d6e38b332d39a82f0bf0f5d1d561b3";
const hash = data => createHash("sha256").update(data).digest("hex");

await mkdir(out, { recursive: true });
for (const kind of ["internal", "compat_internal"]) for (const extension of ["js", "wasm"]) {
  const name = `litert_wasm_${kind}.${extension}`;
  await cp(path.join(root, "node_modules/@litertjs/core/wasm", name), path.join(out, name));
}
const model = path.join(out, "deeplab_v3.tflite");
if (!existsSync(model) || hash(await readFile(model)) !== SHA256) {
  const response = await fetch(MODEL);
  if (!response.ok) throw new Error(`下载抠图模型失败：${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  if (hash(data) !== SHA256) throw new Error("抠图模型的哈希不符，上游文件可能已更新");
  await writeFile(model, data);
}
