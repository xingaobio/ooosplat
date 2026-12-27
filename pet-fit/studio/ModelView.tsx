import { useEffect, useMemo, useRef, useState } from "react";
import type { BodyParams } from "../core/body";
import { COATS } from "../core/coat";
import { fillBackground, lookPoints, shapeFromPhoto, type Look } from "../core/look";
import type { Point } from "../core/photo";
import type { BodyPoint } from "../core/silhouette";
import { TEMPLATES } from "../core/species";
import { eulerAngles, PetScene } from "../app/scene";
import { average, fileUrl, type Media, type Pet, type PetRecord, type Run } from "./api";

const FIELDS = { back: "backLength", chest: "chestGirth", neck: "neckGirth", waist: "waistGirth", height: "height" } as const;
const BODY: BodyPoint[] = ["neckBase", "tailBase", "chestTop", "chestBottom", "neckTop", "neckBottom"];

function pixels(image: HTMLImageElement, width: number, height: number): Uint8ClampedArray {
  const canvas = document.createElement("canvas"), context = canvas.getContext("2d", { willReadFrequently: true })!;
  canvas.width = width; canvas.height = height;
  context.drawImage(image, 0, 0, width, height);
  return context.getImageData(0, 0, width, height).data;
}

const load = (url: string) => new Promise<HTMLImageElement>((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = reject; image.src = url; });

function edited(media: Media, run: Run): Record<BodyPoint, Point> {
  const from = media.points?.points ?? run.result.auto!.points;
  return Object.fromEntries(BODY.map(name => [name, from[name as keyof typeof from]])) as Record<BodyPoint, Point>;
}

/** 把照片的毛色变成模型的贴图。 */
async function makeLook(media: Media, run: Run): Promise<Look> {
  const { width = 1, height = 1, auto } = run.result, scale = Math.min(1, 720 / Math.max(width, height)), w = Math.round(width * scale), h = Math.round(height * scale);
  const [image, mask] = await Promise.all([load(fileUrl(media.id, "image.jpg", run.id)), load(fileUrl(media.id, "mask.png", run.id))]);
  const inside = pixels(mask, w, h), data = Uint8Array.from({ length: w * h }, (_, i) => Number(inside[i * 4] > 127));
  const points = Object.fromEntries(Object.entries(lookPoints(auto!, edited(media, run))).map(([name, p]) => [name, { x: p.x * scale, y: p.y * scale }])) as Look["points"];
  return { rgba: fillBackground(pixels(image, w, h), { width: w, height: h, data }), width: w, height: h, points };
}

export function ModelView({ pet, record }: { pet: Pet; record: PetRecord }) {
  const canvas = useRef<HTMLCanvasElement>(null), [scene, setScene] = useState<PetScene>(), [look, setLook] = useState<Look>(), [wanted, setWanted] = useState<"body" | "scan">("body"), [loaded, setLoaded] = useState<string>(), [message, setMessage] = useState("");
  const scan = record.runs.filter(run => run.kind === "scan" && run.state === "done").at(-1);
  const side = useMemo(() => record.media.map(media => ({ media, run: record.runs.filter(run => run.media === media.id && run.kind === "side" && run.result.raw).at(-1) })).filter((item): item is { media: Media; run: Run } => Boolean(item.run)).sort((a, b) => Number(Boolean(b.media.points)) - Number(Boolean(a.media.points)))[0], [record]);

  // 轮询会不断换新的对象，内容没变就不重建模型。
  const known = JSON.stringify(Object.fromEntries(Object.keys(FIELDS).map(name => [name, average(record.measurements[name]) ?? record.estimates.best[name]?.value])));
  const sideKey = side && `${side.media.id}/${side.run.id}/${JSON.stringify(side.media.points)}`;
  const ratio = record.estimates.width.ratio;
  const body = useMemo<BodyParams | undefined>(() => {
    const sizes = JSON.parse(known) as Partial<Record<keyof typeof FIELDS, number>>, template = TEMPLATES[pet.species];
    const reference = (Object.keys(FIELDS) as (keyof typeof FIELDS)[]).find(name => sizes[name]);
    if (!reference) return undefined;
    const scale = sizes[reference]! / template[FIELDS[reference]], out = { ...template, chestRatio: ratio };
    for (const key of ["backLength", "chestGirth", "neckGirth", "waistGirth", "height", "legGirth"] as const) out[key] *= scale;
    for (const [name, key] of Object.entries(FIELDS)) if (sizes[name as keyof typeof FIELDS]) out[key] = sizes[name as keyof typeof FIELDS]!;
    if (side) try { out.neckAngle = shapeFromPhoto(out, edited(side.media, side.run), side.run.result.auto?.ground ?? 0, 1).neckAngle; } catch { /* 用模板的角度 */ }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [known, sideKey, pet.species, ratio]);
  const shown = Boolean(body);

  useEffect(() => {
    if (!shown) return;
    let current: PetScene | undefined, gone = false;
    PetScene.create(canvas.current!).then(created => { if (gone) created.destroy(); else { current = created; setScene(created); } }, () => setMessage("这台设备的浏览器不支持 3D 显示，其他功能不受影响。"));
    return () => { gone = true; current?.destroy(); setScene(undefined); setLoaded(undefined); };
  }, [shown]);
  useEffect(() => {
    let gone = false;
    setLook(undefined);
    if (side?.run.result.auto) makeLook(side.media, side.run).then(next => { if (!gone) setLook(next); }, () => undefined);
    return () => { gone = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sideKey]);
  const view = wanted === "scan" && scan && loaded === scan.id ? "pet" : "body";
  useEffect(() => { if (scene && body) scene.update({ body, species: pet.species, coat: pet.coat, loft: COATS[pet.coat].loft, colour: "#c0a078", look, view }); }, [scene, body, pet.species, pet.coat, look, view]);

  const openScan = async () => {
    setWanted("scan");
    if (!scene || !body || !scan || loaded === scan.id) return;
    setMessage("正在读取 3D 模型…");
    try {
      const name = scan.result.model ?? "model.sog", response = await fetch(fileUrl(scan.id, name));
      if (!response.ok) throw new Error("模型文件不见了，请重试 3D 重建。");
      await scene.loadSplat(new File([await response.blob()], name));
      scene.poseSplat(scene.alignSplat(scene.guessPose(body, scan.result.rotation && eulerAngles(scan.result.rotation), 0.002), body));
      setLoaded(scan.id); setMessage("");
    } catch (error) { setMessage((error as Error).message); }
  };
  if (!body) return null;
  return <section className="card model"><div className="head"><h3>3D 模型</h3>
    {scan && <div className="segment" role="group" aria-label="显示哪个模型"><button aria-pressed={wanted === "body"} onClick={() => setWanted("body")}>体型模型</button><button aria-pressed={wanted === "scan"} onClick={() => void openScan()}>实拍重建</button></div>}
    <div className="segment" role="group" aria-label="视角">{([["侧面", 90, 4], ["正面", 8, 6], ["俯视", 90, 85]] as const).map(([name, yaw, pitch]) => <button key={name} onClick={() => scene?.setView(yaw, pitch)}>{name}</button>)}</div></div>
    <div className="stage"><canvas ref={canvas} tabIndex={0} aria-label="三维模型，拖动旋转，滚轮缩放" /></div>
    <p className="dim">{message || (view === "pet" ? "用视频或多张照片重建，外观接近真实。" : "按上面的尺寸生成，软尺优先。头、耳朵和尾巴是标准形状。")}</p>
  </section>;
}
