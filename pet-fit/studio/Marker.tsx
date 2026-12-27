import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Choice } from "./App";
import { call, fileUrl, type Marks, type Media, type Run } from "./api";

const LABELS: Record<string, string> = {
  neckBase: "颈根（项圈下方、肩胛前）", tailBase: "尾根", chestTop: "胸最深处的背部", chestBottom: "胸底（前腿后方）",
  neckTop: "脖子上缘", neckBottom: "脖子下缘", belly: "腰最细处的肚子", ground: "脚底", cardA: "卡片长边的一端", cardB: "卡片长边的另一端",
  chestLeft: "胸部最宽处的一侧", chestRight: "胸部最宽处的另一侧",
};
const LINES: [string, string, string][] = [["neckBase", "tailBase", "背长"], ["chestTop", "chestBottom", "胸深"], ["neckTop", "neckBottom", "颈"], ["cardA", "cardB", "卡片"], ["chestLeft", "chestRight", "胸宽"]];
const BODY = ["neckBase", "tailBase", "chestTop", "chestBottom", "neckTop", "neckBottom", "belly", "ground", "chestLeft", "chestRight"];
type View = "side" | "top";
type From = "saved" | "auto" | "start";

/** 没有自动标点时的起点：头朝右的大致位置，用户再拖。 */
const START: Record<string, [number, number]> = { neckBase: [0.66, 0.36], tailBase: [0.26, 0.38], chestTop: [0.56, 0.36], chestBottom: [0.56, 0.62], neckTop: [0.7, 0.27], neckBottom: [0.77, 0.42], belly: [0.42, 0.58], ground: [0.55, 0.88] };
const TOP_START: Record<string, [number, number]> = { neckBase: [0.5, 0.35], tailBase: [0.5, 0.75], chestLeft: [0.4, 0.45], chestRight: [0.6, 0.45] };

const viewOf = (media: Media, run: Run): View => media.view || run.result.view || "side";

function initial(media: Media, run: Run, view: View): { marks: Marks; from: From } {
  if (media.points) return { marks: media.points.points, from: "saved" };
  const { auto, top, width = 1, height = 1 } = run.result;
  if (view === "top" && top) return { marks: top, from: "auto" };
  if (view === "side" && auto) return { marks: { ...auto.points, belly: auto.belly, ground: { x: auto.frontPaw.x, y: auto.ground } }, from: "auto" };
  return { marks: Object.fromEntries(Object.entries(view === "top" ? TOP_START : START).map(([name, [x, y]]) => [name, { x: x * width, y: y * height }])), from: "start" };
}

export function Marker({ media, run, onClose, onSaved }: { media: Media; run: Run; onClose: () => void; onSaved: () => Promise<void> }) {
  const { width = 1, height = 1, auto, top } = run.result, view = viewOf(media, run), [{ marks, from }, setState] = useState(() => initial(media, run, view)), [dragging, setDragging] = useState<string>(), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null), svg = useRef<SVGSVGElement>(null), unit = Math.max(width, height) / 100, image = fileUrl(media.id, "image.jpg", run.id);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const setMarks = (change: (now: Marks) => Marks) => setState(now => ({ ...now, marks: change(now.marks) }));
  const at = (event: PointerEvent) => { const box = svg.current!.getBoundingClientRect(), clamp = (value: number, max: number) => Math.min(max, Math.max(0, value)); return { x: clamp((event.clientX - box.left) / box.width * width, width), y: clamp((event.clientY - box.top) / box.height * height, height) }; };
  const down = (event: PointerEvent<SVGSVGElement>) => {
    const p = at(event), box = svg.current!.getBoundingClientRect(), near = Object.entries(marks).map(([name, q]) => ({ name, gap: (name === "ground" ? Math.abs(q.y - p.y) : Math.hypot(q.x - p.x, q.y - p.y)) * box.width / width + (name === "ground" ? 6 : 0) })).sort((a, b) => a.gap - b.gap)[0];
    if (near.gap > 30) return;
    svg.current!.setPointerCapture(event.pointerId); setDragging(near.name);
  };
  const nudge = (name: string, x: number, y: number) => setMarks(now => ({ ...now, [name]: { x: Math.min(width, Math.max(0, now[name].x + x)), y: Math.min(height, Math.max(0, now[name].y + y)) } }));
  const save = async () => {
    setBusy(true);
    try { await call(`media/${media.id}/points`, "PUT", { points: marks }); await onSaved(); } catch (error) { setMessage((error as Error).message); setBusy(false); }
  };
  const turn = async (next: string) => { if (next === view) return; setBusy(true); try { await call(`media/${media.id}`, "PATCH", { view: next }); await onSaved(); } catch (error) { setMessage((error as Error).message); setBusy(false); } };
  const forget = async () => { setBusy(true); try { await call(`media/${media.id}/points`, "DELETE"); await onSaved(); } catch (error) { setMessage((error as Error).message); setBusy(false); } };
  const flip = () => setMarks(now => Object.fromEntries(Object.entries(now).map(([name, p]) => [name, name.startsWith("card") ? p : { x: width - p.x, y: p.y }])));
  const card = Boolean(marks.cardA), toggleCard = () => setMarks(({ cardA, cardB, ...rest }) => cardA && cardB ? rest : { ...rest, cardA: { x: width * 0.42, y: height * 0.5 }, cardB: { x: width * 0.52, y: height * 0.5 } });
  const active = dragging && marks[dragging];
  return <dialog ref={dialog} className="marker" onClose={onClose} aria-label="检查标点">
    <div className="photo">
      <svg ref={svg} viewBox={`0 0 ${width} ${height}`} style={{ aspectRatio: `${width} / ${height}` }} role="group" aria-label="标点，可拖动，也可以选中后用方向键移动" onPointerDown={down} onPointerMove={event => { if (dragging) { const p = at(event); setMarks(now => ({ ...now, [dragging]: p })); } }} onPointerUp={() => setDragging(undefined)} onPointerCancel={() => setDragging(undefined)}>
        <image href={image} width={width} height={height} />
        {marks.ground && <><line className="ground" x1={0} x2={width} y1={marks.ground.y} y2={marks.ground.y} />
        <text x={unit} y={marks.ground.y - unit} fontSize={unit * 2.4}>脚底</text></>}
        {LINES.map(([a, b, label]) => marks[a] && marks[b] && <g key={a}><line x1={marks[a].x} y1={marks[a].y} x2={marks[b].x} y2={marks[b].y} /><text x={(marks[a].x + marks[b].x) / 2 + unit} y={(marks[a].y + marks[b].y) / 2 - unit} fontSize={unit * 2.4}>{label}</text></g>)}
        {marks.belly && <text x={marks.belly.x + unit} y={marks.belly.y + unit * 3.4} fontSize={unit * 2.4}>腰</text>}
        {[...BODY, "cardA", "cardB"].filter(name => marks[name] && name !== "ground").map(name => <circle key={name} cx={marks[name].x} cy={marks[name].y} r={unit * 0.9} tabIndex={0} aria-label={LABELS[name]} data-card={name.startsWith("card")} onKeyDown={event => { const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]; if (step) { event.preventDefault(); nudge(name, step[0] * unit / 4, step[1] * unit / 4); } }}><title>{LABELS[name]}</title></circle>)}
      </svg>
      {active && <svg className={active.x < width / 2 ? "loupe right" : "loupe"} viewBox={`${active.x - unit * 6} ${active.y - unit * 6} ${unit * 12} ${unit * 12}`} aria-hidden="true"><image href={image} width={width} height={height} /><path d={`M${active.x - unit * 2} ${active.y}h${unit * 4}M${active.x} ${active.y - unit * 2}v${unit * 4}`} /></svg>}
    </div>
    <div className="tools">
      <h3>{from === "saved" ? "标点已确认" : from === "auto" ? "这些点对吗？" : "把点拖到身体上"}</h3>
      <p>{dragging ? LABELS[dragging] : view === "top" ? "颈根和尾根点在背的两头，另外两点放在前腿后方、身体最宽处的左右边缘。只用来量胸宽。" : from === "start" ? "没有自动标出来，下面是大致位置。头朝左时先点“左右翻转”。" : "不对的拖一下。确认过的照片才会用来修正估算。"}</p>
      {run.result.note && from !== "saved" && <p className="note">{run.result.note}</p>}
      {media.kind === "photo" && <div className="filters"><Choice label="拍摄方向" choices={{ side: "正侧面", top: "从背上往下" }} value={view} onChange={next => void turn(next)} /></div>}
      {media.kind === "photo" && <p className="dim">方向认错了就在这里改，会重新识别。</p>}
      {view === "side" && <label className="check"><input type="checkbox" checked={card} onChange={toggleCard} />身侧贴了银行卡大小的卡片</label>}
      {card && <p className="dim">把两个蓝点拖到卡片长边的两端。没有量背长时，用它换算真实大小。</p>}
      <div className="row">
        <button className="primary" disabled={busy} onClick={() => void save()}>{from === "auto" ? "没问题，保存" : "保存"}</button>
        {view === "side" && <button onClick={flip}>左右翻转</button>}
        {(view === "top" ? top : auto) && from !== "auto" && <button disabled={busy} onClick={() => void forget()}>恢复自动标点</button>}
        <button onClick={() => dialog.current?.close()}>关闭</button>
      </div>
      {message && <p role="alert" className="note bad">{message}</p>}
    </div>
  </dialog>;
}
