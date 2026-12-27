/** 重建服务的客户端。网页和服务在同一个地址。 */
export interface ReconstructResult { model: string; bytes: number; splats: number; rotation: [number, number, number, number]; coverage: number; frames: number; registered: number }
export interface Job { id: string; state: "uploading" | "queued" | "running" | "done" | "failed" | "cancelled"; stage: string; progress: number; error: string; ahead?: number; result: ReconstructResult }
export interface Health { ready: boolean; missing: string[]; gpu: boolean; needsKey: boolean; maxFileBytes: number; maxFiles: number }

export class ServiceError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const auth = (key: string): Record<string, string> => key ? { authorization: `Bearer ${key}` } : {};

function reason(text: string, status: number): ServiceError {
  try {
    const { detail } = JSON.parse(text) as { detail?: unknown };
    if (typeof detail === "string") return new ServiceError(detail, status);
  } catch { /* 不是 JSON，用下面的说法 */ }
  return new ServiceError(status ? `重建服务出错（${status}）` : "连不上重建服务，请检查网络", status);
}

async function call(path: string, key: string, method = "GET", signal?: AbortSignal): Promise<Response> {
  let response: Response;
  try { response = await fetch(path, { method, headers: auth(key), signal }); } catch (error) {
    if (signal?.aborted) throw error;
    throw reason("", 0);
  }
  if (!response.ok) throw reason(await response.text(), response.status);
  return response;
}

/** 返回空表示当前网页没有连接重建服务。 */
export async function health(): Promise<Health | undefined> {
  try {
    const response = await fetch("api/health"), body = await response.json() as Health & { service?: string };
    return body.service === "pet-fit" ? body : undefined;
  } catch { return undefined; }
}

export const getJob = async (id: string, key: string) => await (await call(`api/jobs/${id}`, key)).json() as Job;
export const deleteJob = async (id: string, key: string) => { await call(`api/jobs/${id}`, key, "DELETE"); };
export const getModel = async (job: Job, key: string) => new File([await (await call(`api/jobs/${job.id}/model`, key)).blob()], job.result.model);

/** 上传需要进度，fetch 没有，所以用 XHR。 */
function put(path: string, file: File, key: string, signal: AbortSignal, onBytes: (loaded: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest(), abort = () => xhr.abort();
    xhr.open("PUT", path);
    for (const [name, value] of Object.entries(auth(key))) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = event => onBytes(event.loaded);
    xhr.onload = () => xhr.status < 300 ? resolve() : reject(reason(xhr.responseText, xhr.status));
    xhr.onerror = () => reject(reason("", 0));
    xhr.onabort = () => reject(new DOMException("已取消", "AbortError"));
    xhr.onloadend = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort);
    xhr.send(file);
  });
}

export async function submit(files: File[], key: string, signal: AbortSignal, onProgress: (share: number) => void): Promise<Job> {
  const { id } = await (await call("api/jobs", key, "POST", signal)).json() as Job;
  try {
    const total = files.reduce((sum, file) => sum + file.size, 0);
    let done = 0;
    for (const [index, file] of files.entries()) {
      await put(`api/jobs/${id}/files/${index}?name=${encodeURIComponent(file.name)}`, file, key, signal, loaded => onProgress((done + loaded) / total));
      done += file.size;
    }
    return await (await call(`api/jobs/${id}/start`, key, "POST", signal)).json() as Job;
  } catch (error) {
    // 没传完的任务不留在服务器上。
    await deleteJob(id, key).catch(() => undefined);
    throw error;
  }
}

/** 上传前先检查，免得传完才知道不行。返回要给用户看的原因。 */
export function checkFiles(files: { name: string; size: number; type: string }[], limits: Pick<Health, "maxFileBytes" | "maxFiles">): string | undefined {
  const videos = files.filter(file => file.type.startsWith("video/") || /\.(mp4|mov|m4v|webm)$/i.test(file.name));
  if (!files.length) return "请先选择视频或照片。";
  if (videos.length && files.length > 1) return "一次请只传一段视频，或者只传照片。";
  if (!videos.length && files.length < 20) return `现在选了 ${files.length} 张照片，至少要 20 张。直接拍一段视频更省事。`;
  if (files.length > limits.maxFiles) return `一次最多 ${limits.maxFiles} 张照片。`;
  if (files.some(file => file.size > limits.maxFileBytes)) return `单个文件不能超过 ${Math.floor(limits.maxFileBytes / 1024 / 1024)} MB。`;
  return undefined;
}

const STAGES: Record<string, string> = { frames: "正在挑选清楚的画面", cameras: "正在计算每个画面的拍摄位置", cutout: "正在抠出宠物", train: "正在生成 3D 模型", finish: "正在整理模型" };

export function describe(job: Job): string {
  if (job.state === "queued") return job.ahead ? `排队中，前面还有 ${job.ahead} 个` : "马上开始";
  if (job.state === "running") return STAGES[job.stage] ?? "正在准备";
  if (job.state === "failed") return job.error;
  if (job.state === "cancelled") return "已取消";
  return job.state === "done" ? "模型做好了" : "正在上传";
}
