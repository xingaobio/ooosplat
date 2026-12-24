import { useState } from "react";
import { Body, CHEST_Q, NECK_Q, type BodyParams } from "../core/body";
import type { OuterGirth } from "../core/coat";
import { facesForward, scanGirth } from "../core/scan";
import { ReconstructPanel } from "./ReconstructPanel";
import { eulerAngles, type PetScene, type SplatPose } from "./scene";

const FIELDS: { key: keyof SplatPose; label: string; span: (body: BodyParams, base: SplatPose) => [number, number, number] }[] = [
  { key: "scale", label: "大小", span: (_, base) => [base.scale * 0.4, base.scale * 2.5, base.scale / 200] },
  { key: "yaw", label: "左右转", span: () => [-180, 180, 1] },
  { key: "pitch", label: "前后倾", span: () => [-180, 180, 1] },
  { key: "roll", label: "侧倾", span: () => [-180, 180, 1] },
  { key: "x", label: "前后移", span: (body, base) => [base.x - body.backLength, base.x + body.backLength, 0.2] },
  { key: "y", label: "上下移", span: (body, base) => [base.y - body.height, base.y + body.height, 0.2] },
  { key: "z", label: "左右移", span: (body, base) => [base.z - 40, base.z + 40, 0.2] },
];

interface Props { scene?: PetScene; body: BodyParams; realBack: boolean; loaded: boolean; onLoaded: (loaded: boolean) => void; onGirths: (outer: { chest: OuterGirth; neck?: OuterGirth }) => void }

export function ScanPanel({ scene, body, realBack, loaded, onLoaded, onGirths }: Props) {
  const [pose, setPose] = useState<SplatPose>(), [base, setBase] = useState<SplatPose>(), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  /** rotation 来自重建服务，已经转正；手动导入的文件只能猜方向。 */
  const open = async (file?: File, rotation?: [number, number, number, number]) => {
    if (!file || !scene) return;
    setBusy(true); setMessage("正在读取模型…");
    try {
      await scene.loadSplat(file);
      let guess = rotation ? scene.guessPose(body, eulerAngles(rotation), 0.002) : scene.guessPose(body);
      if (!rotation && !facesForward(scene.splatPoints(guess), new Body(body))) guess = scene.guessPose(body, { yaw: 180, pitch: 0, roll: 180 });
      guess = scene.alignSplat(guess, body);
      scene.poseSplat(guess);
      setPose(guess); setBase(guess); onLoaded(true); setMessage("");
    } catch (error) { setMessage((error as Error).message); } finally { setBusy(false); }
  };
  const move = (key: keyof SplatPose, value: number) => { const next = { ...pose!, [key]: value }; setPose(next); scene!.poseSplat(next); };
  const measure = () => {
    try {
      const points = scene!.splatPoints(pose!), shape = new Body(body);
      if (!facesForward(points, shape)) throw new Error("扫描的头尾看起来放反了，请把“左右转”调 180 度");
      // 手动对齐和尺度误差另加 4%。
      const widen = (outer: OuterGirth): OuterGirth => ({ ...outer, sigma: Math.hypot(outer.sigma, outer.value * 0.04) });
      const chest = widen(scanGirth(points, shape, CHEST_Q));
      let neck: OuterGirth | undefined;
      try { neck = widen(scanGirth(points, shape, NECK_Q, 1.5)); } catch { /* 脖子处的点不够，不勉强给数 */ }
      onGirths({ chest, ...(neck && { neck }) });
      setMessage(neck ? "已用扫描更新胸围和颈围。" : "已用扫描更新胸围。脖子处的点太少，颈围请用软尺量。");
    } catch (error) { setMessage((error as Error).message); }
  };
  return <section>
    <h2>拍视频自动建模</h2>
    <ReconstructPanel ready={Boolean(scene)} onModel={(file, job) => open(file, job.result.rotation)} />
    <h2>导入做好的模型</h2>
    <p>导入重建好的高斯泼溅模型（.ply 或 .sog），可以展示，也可以辅助量围度。模型只在这台设备上读取。</p>
    <label className="file">{loaded ? "换一个模型" : "选择模型文件"}<input id="scan-file" type="file" accept=".ply,.sog" disabled={!scene || busy} onChange={event => { void open(event.target.files?.[0]); event.target.value = ""; }} /></label>
    {loaded && pose && base && <>
      <p>已经自动对齐。请检查扫描和半透明的身体是否重合，尤其是颈根和尾根，不准就用滑块微调。</p>
      <button className="plain" onClick={() => { const next = scene!.alignSplat(pose, body); setPose(next); scene!.poseSplat(next); }}>重新自动对齐</button>
      {FIELDS.map(({ key, label, span }) => { const [min, max, step] = span(body, base); return <label className="slider" key={key}><span>{label}</span><input id={`scan-${key}`} type="range" min={min} max={max} step={step} value={pose[key]} onChange={event => move(key, Number(event.target.value))} /></label>; })}
      {!realBack && <p className="note">扫描本身没有真实尺度。先用软尺或照片量出背长，才能从扫描读围度。</p>}
      <button className="primary" disabled={!realBack} onClick={measure}>从扫描量胸围和颈围</button>
      <button className="plain" onClick={() => { scene!.removeSplat(); setPose(undefined); onLoaded(false); }}>移除扫描</button>
    </>}
    {message && <p role="status" className="note">{message}</p>}
  </section>;
}
