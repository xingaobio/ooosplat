// 下载判断品种、抠图和找关节点用的模型，共约 190 MB。按哈希检查，已经有的跳过。
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MODELS = [
  { name: "识别品种", file: "siglip2-vision-q4.onnx", repo: "onnx-community/siglip2-base-patch16-224-ONNX", revision: "dedd1e35000301332db9d8d769b3c0f9d5af72ad", source: "onnx/vision_model_q4.onnx", sha256: "03e61be280fb24114facd87a1e1e6b2b654aad49845686da2f930c72740914aa", mirrored: true },
  { name: "找关节点", file: "rtmpose-animal.tflite", repo: "litert-community/RTMPose-Animal-AP10K-LiteRT", revision: "6327e660a12006432867057ca0c0e1ce20272dcc", source: "rtm_animal_fp16.tflite", sha256: "7fbfc03239cebc1f657efab722849bc9b30d36d3d4371118aed2aaf4041e742f", mirrored: true },
  { name: "抠图", file: "birefnet-lite-512.onnx", repo: "studioludens/birefnet-lite-512", revision: "962e67969ec6acec9c19fab76acee4f5e22e990c", source: "onnx/model_fp16.onnx", sha256: "eff9216bb2f9d3f023d9c2b7196845a7485739ab1f231593633e4d2344ffc516", mirrored: false },
];
const folder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.cache/pet-fit-models");
const good = (data, sha256) => createHash("sha256").update(data).digest("hex") === sha256;

async function get({ file, repo, revision, source, sha256, mirrored }) {
  const target = path.join(folder, file), problems = [];
  if (existsSync(target) && good(await readFile(target), sha256)) return;
  // 国内连不上第一个时用第二个，内容相同。
  for (const url of [`https://huggingface.co/${repo}/resolve/${revision}/${source}`, ...mirrored ? [`https://www.modelscope.cn/models/${repo}/resolve/master/${source}`] : []]) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(900_000) });
      if (!response.ok) throw new Error(`状态 ${response.status}`);
      const data = Buffer.from(await response.arrayBuffer());
      if (!good(data, sha256)) throw new Error("文件不对");
      await mkdir(folder, { recursive: true });
      await writeFile(`${target}.part`, data);
      await rename(`${target}.part`, target);
      return;
    } catch (error) { problems.push(`${new URL(url).host}：${error.message}`); }
  }
  throw new Error(problems.join("；"));
}

for (const model of MODELS) {
  try { await get(model); } catch (error) { console.error(`“${model.name}”的模型没有下载成功（${error.message}）`); process.exitCode = 1; }
}
