import { useEffect, useRef, useState } from "react";
import { checkFiles, deleteJob, describe, getJob, getModel, health, ServiceError, submit, type Health, type Job } from "./reconstruct";

const JOB = "pet-fit-job-v1", KEY = "pet-fit-key-v1";
const read = (name: string) => { try { return localStorage.getItem(name) ?? ""; } catch { return ""; } };
const write = (name: string, value: string) => { try { if (value) localStorage.setItem(name, value); else localStorage.removeItem(name); } catch { /* 忽略 */ } };

/** 拍视频 → 上传 → 等待 → 载入模型。离开页面后回来会接着显示进度。 */
export function ReconstructPanel({ ready, onModel }: { ready: boolean; onModel: (file: File, job: Job) => Promise<void> }) {
  const [service, setService] = useState<Health | null>(), [key, setKey] = useState(() => read(KEY)), [id, setId] = useState(() => read(JOB)), [job, setJob] = useState<Job>();
  const [files, setFiles] = useState<File[]>([]), [sent, setSent] = useState<number>(), [message, setMessage] = useState(""), [loading, setLoading] = useState(false);
  const upload = useRef<AbortController>(null);

  useEffect(() => { void health().then(found => setService(found ?? null)); return () => upload.current?.abort(); }, []);
  const remember = (next?: Job) => { setJob(next); setId(next?.id ?? ""); write(JOB, next?.id ?? ""); };

  const active = !job || job.state === "queued" || job.state === "running";
  useEffect(() => {
    if (!service || !id || !active) return;
    let timer = 0, gone = false;
    const poll = async () => {
      try {
        const next = await getJob(id, key);
        if (gone) return;
        setJob(next); setMessage("");
        if (next.state !== "queued" && next.state !== "running") return;
      } catch (error) {
        if (gone) return;
        if (error instanceof ServiceError && error.status === 404) { remember(); setMessage(error.message); return; }
        // 断网时继续重试，任务仍在服务器上跑。
        setMessage((error as Error).message);
        if (error instanceof ServiceError && error.status === 401) return;
      }
      timer = window.setTimeout(poll, 3000);
    };
    void poll();
    return () => { gone = true; window.clearTimeout(timer); };
  }, [service, id, key, active]);

  const start = async () => {
    const problem = checkFiles(files, service!);
    if (problem) { setMessage(problem); return; }
    upload.current = new AbortController();
    setMessage(""); setSent(0);
    try { remember(await submit(files, key, upload.current.signal, setSent)); setFiles([]); }
    catch (error) { setMessage((error as Error).name === "AbortError" ? "已取消上传。" : (error as Error).message); }
    finally { setSent(undefined); }
  };
  const load = async () => {
    setLoading(true); setMessage("");
    try { await onModel(await getModel(job!, key), job!); } catch (error) { setMessage((error as Error).message); } finally { setLoading(false); }
  };
  const remove = async () => {
    try { await deleteJob(id, key); } catch (error) { if (!(error instanceof ServiceError && error.status === 404)) { setMessage((error as Error).message); return; } }
    remember(); setMessage("");
  };

  if (service === undefined) return <p>正在检查重建服务…</p>;
  if (service === null) return <p className="note">这个预览页没有连接重建服务，所以暂时不能上传视频自动建模。可以先在下面导入做好的模型。</p>;
  const share = sent ?? (job?.state === "running" ? job.progress : undefined);
  return <>
    {service.needsKey && <label className="field">访问口令<input id="service-key" type="password" autoComplete="off" value={key} onChange={event => { setKey(event.target.value); write(KEY, event.target.value); }} /></label>}
    {!service.ready && <p className="note">重建服务还没有装好：缺少{service.missing.join("、")}。</p>}
    {service.ready && !service.gpu && <p className="note">服务器没有显卡，生成会非常慢，只适合测试。</p>}
    {!id && sent === undefined && <>
      <ol className="tips"><li>让宠物站好或趴好，全程尽量不动。</li><li>慢慢绕它走一整圈，拍 20 到 60 秒。</li><li>让它占画面一半以上，头和脚都要拍到。</li></ol>
      <label className="file">{files.length ? files.length === 1 ? files[0].name : `已选 ${files.length} 张照片` : "选择一段视频，或 20 张以上照片"}<input id="reconstruct-files" type="file" multiple accept="video/*,image/jpeg,image/png,image/webp" onChange={event => { setFiles([...event.target.files ?? []]); setMessage(""); event.target.value = ""; }} /></label>
      <p>素材会上传到重建服务器，做完后立即删除，只保留模型。</p>
      <button className="primary" disabled={!service.ready || !files.length} onClick={() => void start()}>开始建模</button>
    </>}
    {share !== undefined && <label className="progress">{sent !== undefined ? "正在上传" : describe(job!)}，{Math.round(share * 100)}%<progress max={1} value={share} /></label>}
    {sent !== undefined && <button className="plain" onClick={() => upload.current?.abort()}>取消上传</button>}
    {id && job && <>
      {job.state !== "running" && <p role="status" className="note">{describe(job)}{job.state === "done" && job.result.coverage < 300 && `。只拍到了约 ${job.result.coverage} 度，没拍到的一侧会不完整`}</p>}
      {job.state === "done" && <button className="primary" disabled={!ready || loading} onClick={() => void load()}>{loading ? "正在载入…" : "载入 3D 模型"}</button>}
      <button className="plain" onClick={() => void remove()}>{active ? "取消建模" : job.state === "done" ? "删除这个模型，重新拍" : "重新开始"}</button>
    </>}
    {message && <p role="alert" className="note">{message}</p>}
  </>;
}
