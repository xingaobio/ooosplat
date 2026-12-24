import { useEffect, useRef, useState, type PointerEvent } from "react";
import { measurePhotos, SIDE_POINTS, TOP_POINTS, type PhotoResult, type Point, type SidePoint, type TopPoint } from "../core/photo";

type View = "side" | "top";
type Name = SidePoint | TopPoint;
interface Photo { url: string; width: number; height: number; points: Partial<Record<Name, Point>> }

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

export function PhotoPanel({ chestRatio, onResult }: { chestRatio: number; onResult: (result: PhotoResult) => void }) {
  const [view, setView] = useState<View>("side"), [photos, setPhotos] = useState<Partial<Record<View, Photo>>>({}), [message, setMessage] = useState("");
  const [dragging, setDragging] = useState<Name>();
  const svg = useRef<SVGSVGElement>(null), urls = useRef<string[]>([]);
  useEffect(() => () => urls.current.forEach(url => URL.revokeObjectURL(url)), []);
  const photo = photos[view], next = photo && NAMES[view].find(name => !photo.points[name]);

  const open = (file?: File) => {
    if (!file) return;
    const url = URL.createObjectURL(file), image = new Image();
    urls.current.push(url);
    image.onload = () => { setMessage(""); setPhotos(all => ({ ...all, [view]: { url, width: image.naturalWidth, height: image.naturalHeight, points: {} } })); };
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
    <p>把一张银行卡大小的卡片贴在狗身侧，让狗自然站直，从正侧面拍。再从正上方拍一张会更准。照片只在这台设备上处理。</p>
    <div className="segment" role="group" aria-label="照片角度">
      {(["side", "top"] as const).map(name => <button key={name} aria-pressed={view === name} onClick={() => setView(name)}>{name === "side" ? "侧面（必需）" : "俯视（更准）"}</button>)}
    </div>
    <label className="file">{photo ? "换一张照片" : view === "side" ? "选择侧面照" : "选择俯视照"}<input id={`photo-${view}`} type="file" accept="image/*" onChange={event => { open(event.target.files?.[0]); event.target.value = ""; }} /></label>
    {photo && <>
      <p className="step" aria-live="polite">{next ? <>点一下：<b>{LABELS[next]}</b></> : "点已标完，可以拖动微调。"}</p>
      <div className="photo">
        <svg ref={svg} viewBox={`0 0 ${photo.width} ${photo.height}`} role="img" aria-label="标点用的照片" onPointerDown={down} onPointerMove={event => dragging && place(dragging, event)} onPointerUp={() => setDragging(undefined)} onPointerCancel={() => setDragging(undefined)}>
          <image href={photo.url} width={photo.width} height={photo.height} />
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
    <button className="primary" disabled={!photos.side} onClick={submit}>计算尺寸</button>
    {message && <p role="status" className="note">{message}</p>}
  </section>;
}
