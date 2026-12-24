import { useEffect, useRef, useState, type PointerEvent } from "react";
import { fillBackground, lookPoints, type Look } from "../core/look";
import { measurePhotos, SIDE_POINTS, TOP_POINTS, type PhotoResult, type Point, type SidePoint, type TopPoint } from "../core/photo";
import { guessLandmarks, type BodyPoint, type Landmarks, type Mask } from "../core/silhouette";
import { cutOutPet, type Cutout } from "./segment";

type View = "side" | "top";
type Name = SidePoint | TopPoint;
interface Photo { url: string; width: number; height: number; points: Partial<Record<Name, Point>>; found?: { cutout: Cutout; landmarks: Landmarks; /** 盖住背景的图层 */ shade: string } }

const LABELS: Record<Name, string> = {
  cardA: "卡片长边的一端", cardB: "卡片长边的另一端", neckBase: "颈根（项圈下方、肩胛前）", tailBase: "尾根",
  chestTop: "胸最深处的背部", chestBottom: "胸最深处的胸底（前腿后方）", neckTop: "脖子上缘", neckBottom: "脖子下缘",
  chestLeft: "胸部最宽处左边", chestRight: "胸部最宽处右边", neckLeft: "脖子左边", neckRight: "脖子右边",
};
const LINES: Record<View, [Name, Name][]> = {
  side: [["cardA", "cardB"], ["neckBase", "tailBase"], ["chestTop", "chestBottom"], ["neckTop", "neckBottom"]],
  top: [["cardA", "cardB"], ["chestLeft", "chestRight"], ["neckLeft", "neckRight"]],
};
const NAMES: Record<View, readonly Name[]> = { side: SIDE_POINTS, top: TOP_POINTS };

const BODY_POINTS = SIDE_POINTS.filter((name): name is BodyPoint => name !== "cardA" && name !== "cardB");

function shadeOf({ width, height, data }: Mask): string {
  const canvas = document.createElement("canvas"), context = canvas.getContext("2d")!, image = new ImageData(width, height);
  canvas.width = width; canvas.height = height;
  data.forEach((value, i) => { image.data[i * 4 + 3] = value ? 0 : 150; });
  context.putImageData(image, 0, 0);
  return canvas.toDataURL();
}

export interface PhotoLook { look: Look; /** 以下都是原照片的像素 */ points: Record<BodyPoint, Point>; ground: number }
interface Props { chestRatio: number; onResult: (result: PhotoResult) => void; onLook: (look: PhotoLook) => void }

export function PhotoPanel({ chestRatio, onResult, onLook }: Props) {
  const [view, setView] = useState<View>("side"), [photos, setPhotos] = useState<Partial<Record<View, Photo>>>({}), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState<Name>();
  const svg = useRef<SVGSVGElement>(null), urls = useRef<string[]>([]);
  useEffect(() => () => urls.current.forEach(url => URL.revokeObjectURL(url)), []);
  const photo = photos[view], next = photo && NAMES[view].find(name => !photo.points[name]);

  const dress = ({ points, found }: Photo) => {
    if (!found) return;
    const { cutout: { mask, rgba, scale }, landmarks } = found, chosen = Object.fromEntries(BODY_POINTS.map(name => [name, points[name]!])) as Record<BodyPoint, Point>;
    const small = Object.fromEntries(Object.entries(lookPoints(landmarks, chosen)).map(([name, p]) => [name, { x: p.x * scale, y: p.y * scale }])) as Look["points"];
    onLook({ look: { rgba: fillBackground(rgba, mask), width: mask.width, height: mask.height, points: small }, points: chosen, ground: landmarks.ground });
  };
  /** 抠图、标点、贴到模型上。失败时用户仍可以手动标点量尺寸。 */
  const recognise = async (image: HTMLImageElement, photo: Photo) => {
    const mine = () => urls.current[urls.current.length - 1] === photo.url;
    setBusy(true);
    try {
      const cutout = await cutOutPet(image), guess = cutout && guessLandmarks(cutout.mask);
      if (!mine()) return;
      if (!cutout) { setMessage("照片里没找到狗。请换一张，或者手动标点。"); return; }
      if (!guess) { setMessage("找到了狗，但看不出站立的侧面。请让狗站直，从正侧面拍，或者手动标点。"); return; }
      const back = (p: Point): Point => ({ x: p.x / cutout.scale, y: p.y / cutout.scale });
      const landmarks: Landmarks = { ...guess, points: Object.fromEntries(Object.entries(guess.points).map(([name, p]) => [name, back(p)])) as Landmarks["points"], ground: guess.ground / cutout.scale, nose: back(guess.nose), crown: back(guess.crown), belly: back(guess.belly), frontPaw: back(guess.frontPaw), rearPaw: back(guess.rearPaw) };
      // 识别期间用户自己标的点优先。
      const ready = (now: Photo): Photo => ({ ...now, points: { ...landmarks.points, ...now.points }, found: { cutout, landmarks, shade: shadeOf(cutout.mask) } });
      setPhotos(all => all.side?.url === photo.url ? { ...all, side: ready(all.side) } : all);
      dress(ready(photo));
      setMessage(guess.sideOn ? "已按这张照片更新模型。请检查黄点，拖动后可以重新贴。" : "已更新模型，但狗像是斜着站或扭着头，比例和花纹会不准。最好看着前方，从正侧面再拍一张。");
    } catch (error) {
      console.error(error);
      if (mine()) setMessage("这台设备上没能自动识别，请手动标点。");
    } finally { if (mine()) setBusy(false); }
  };
  const open = (file?: File) => {
    if (!file) return;
    const url = URL.createObjectURL(file), image = new Image();
    urls.current.push(url);
    image.onload = () => {
      const photo: Photo = { url, width: image.naturalWidth, height: image.naturalHeight, points: {} };
      setMessage("");
      setPhotos(all => ({ ...all, [view]: photo }));
      if (view === "side") void recognise(image, photo);
    };
    image.onerror = () => setMessage("浏览器打不开这张照片，请换成 JPG 或 PNG。");
    image.src = url;
  };
  const place = (name: Name, event: PointerEvent) => {
    const box = svg.current!.getBoundingClientRect(), clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));
    const point = { x: clamp(((event.clientX - box.left) / box.width) * photo!.width, photo!.width), y: clamp(((event.clientY - box.top) / box.height) * photo!.height, photo!.height) };
    setPhotos(all => ({ ...all, [view]: { ...all[view]!, points: { ...all[view]!.points, [name]: point } } }));
  };
  const down = (event: PointerEvent<SVGSVGElement>) => {
    if (!photo) return;
    const box = svg.current!.getBoundingClientRect();
    // 点在已有标记附近就拖动它，否则放下一个点。没标完时范围收小，免得挡住相邻的点。
    const near = NAMES[view].map(name => ({ name, point: photo.points[name] })).filter(item => item.point).map(({ name, point }) => ({ name, gap: Math.hypot((point!.x / photo.width) * box.width - (event.clientX - box.left), (point!.y / photo.height) * box.height - (event.clientY - box.top)) })).sort((a, b) => a.gap - b.gap)[0];
    const name = near && near.gap < (next ? 10 : 24) ? near.name : next;
    if (!name) return;
    svg.current!.setPointerCapture(event.pointerId);
    setDragging(name);
    if (name === next) place(name, event);
  };
  const submit = () => {
    try { onResult(measurePhotos(photos.side?.points ?? {}, photos.top?.points, chestRatio)); setMessage("已算出尺寸，并更新了模型。"); } catch (error) { setMessage((error as Error).message); }
  };
  const undo = () => {
    const last = [...NAMES[view]].reverse().find(name => photo?.points[name]);
    if (last) setPhotos(all => ({ ...all, [view]: { ...all[view]!, points: { ...all[view]!.points, [last]: undefined } } }));
  };
  const active = dragging && photo?.points[dragging], unit = photo ? Math.max(photo.width, photo.height) / 100 : 1;

  return <section>
    <p>让狗自然站直，从正侧面拍一张。应用会抠出狗、标好身体上的点，再把毛色花纹贴到模型上。照片只在这台设备上处理。</p>
    <p>要量出厘米数，拍的时候在狗身侧贴一张银行卡大小的卡片。再从正上方拍一张会更准。</p>
    <div className="segment" role="group" aria-label="照片角度">
      {(["side", "top"] as const).map(name => <button key={name} aria-pressed={view === name} onClick={() => setView(name)}>{name === "side" ? "侧面（必需）" : "俯视（更准）"}</button>)}
    </div>
    <label className="file">{photo ? "换一张照片" : view === "side" ? "选择侧面照" : "选择俯视照"}<input id={`photo-${view}`} type="file" accept="image/*" onChange={event => { open(event.target.files?.[0]); event.target.value = ""; }} /></label>
    {photo && <>
      <p className="step" aria-live="polite">{busy && view === "side" ? "正在识别。第一次要下载约 14 MB。" : photo.found && next?.startsWith("card") ? <>有卡片就点一下：<b>{LABELS[next]}</b>。没有可以跳过。</> : next ? <>点一下：<b>{LABELS[next]}</b></> : "点已标完，可以拖动微调。"}</p>
      <div className="photo">
        <svg ref={svg} viewBox={`0 0 ${photo.width} ${photo.height}`} role="img" aria-label="标点用的照片" onPointerDown={down} onPointerMove={event => dragging && place(dragging, event)} onPointerUp={() => setDragging(undefined)} onPointerCancel={() => setDragging(undefined)}>
          <image href={photo.url} width={photo.width} height={photo.height} />
          {photo.found && <image href={photo.found.shade} width={photo.width} height={photo.height} preserveAspectRatio="none" />}
          {LINES[view].map(([a, b]) => { const p = photo.points[a], q = photo.points[b]; return p && q && <line key={a} x1={p.x} y1={p.y} x2={q.x} y2={q.y} />; })}
          {NAMES[view].map(name => { const p = photo.points[name]; return p && <circle key={name} cx={p.x} cy={p.y} r={unit * 1.1} />; })}
        </svg>
        {active && <svg className={active.x < photo.width / 2 ? "loupe right" : "loupe"} viewBox={`${active.x - unit * 6} ${active.y - unit * 6} ${unit * 12} ${unit * 12}`} aria-hidden="true">
          <image href={photo.url} width={photo.width} height={photo.height} />
          <path d={`M${active.x - unit * 2} ${active.y}h${unit * 4}M${active.x} ${active.y - unit * 2}v${unit * 4}`} />
        </svg>}
      </div>
      <button className="plain" onClick={undo}>撤销上一个点</button>
    </>}
    {view === "side" && photo?.found && <button className="primary" disabled={BODY_POINTS.some(name => !photo.points[name])} onClick={() => { dress(photo); setMessage("已按现在的点重新贴到模型上。"); }}>重新贴到模型上</button>}
    <button className="primary" disabled={!photos.side} onClick={submit}>计算尺寸</button>
    {message && <p role="status" className="note">{message}</p>}
  </section>;
}
