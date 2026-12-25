import { useEffect, useMemo, useState } from "react";
import { measureSide } from "../core/analyse";
import { TEMPLATES } from "../core/species";
import { call, type Options, type Reference, type References } from "./api";
import { Choice } from "./App";

const GIRTHS = ["neck", "chest"] as const;
const RATIOS = [["chest", "back"], ["neck", "chest"]] as const;
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const percent = (value: number) => `${value > 0 ? "+" : ""}${(value * 100).toFixed(0)}%`;

/** 只用侧面图和背长估算围度，和商家标的比。返回相差的比例。 */
function check({ points, sizes, species }: Reference): Partial<Record<typeof GIRTHS[number], { value: number; off: number }>> {
  if (!points || !sizes.back) return {};
  const raw = measureSide(points, points.ground, points.belly, TEMPLATES[species]), scale = sizes.back / raw.back!;
  return Object.fromEntries(GIRTHS.filter(name => sizes[name]).map(name => { const value = raw[name]! * scale; return [name, { value, off: value / sizes[name] - 1 }]; }));
}

export function ReferencePage({ options }: { options: Options }) {
  const [data, setData] = useState<References>(), [message, setMessage] = useState(""), [species, setSpecies] = useState("all"), [kind, setKind] = useState("all"), [sending, setSending] = useState<{ done: number; total: number }>();
  const load = async () => { try { setData(await call<References>("references")); } catch (error) { setMessage((error as Error).message); } };
  useEffect(() => { void load(); }, []);
  const checks = useMemo(() => new Map(data?.items.map(item => [item.id, check(item)])), [data]);
  // 真实猫狗的比例范围，用来提醒哪些模特的体型不像真的。
  const ranges = useMemo(() => new Map((["dog", "cat"] as const).flatMap(id => RATIOS.map(([a, b]) => {
    const found = data?.items.filter(item => item.kind === "live" && item.species === id && item.sizes[a] && item.sizes[b]).map(item => item.sizes[a] / item.sizes[b]) ?? [];
    return [id + a, found.length >= 10 ? [Math.min(...found), Math.max(...found)] : undefined] as const;
  }))), [data]);
  if (!data) return <p className={message ? "note" : ""}>{message || "正在打开…"}</p>;

  const missing = data.items.filter(item => item.image && !item.saved), shown = data.items.filter(item => (species === "all" || item.species === species) && (kind === "all" || item.kind === kind));
  const download = async () => {
    const queue = [...missing], total = queue.length;
    let done = 0, failed = 0;
    setMessage(""); setSending({ done, total });
    const work = async () => { for (let item = queue.shift(); item; item = queue.shift()) { try { await call(`references/${item.id}/image`, "POST"); } catch { failed++; } setSending({ done: ++done, total }); } };
    await Promise.all([work(), work(), work()]);
    setSending(undefined); await load();
    if (failed) setMessage(`有 ${failed} 张没有下载成功，可能是对方网站暂时打不开。可以再点一次。`);
  };
  return <article>
    <h2>参考数据</h2>
    <p className="lead">网上公开的猫狗模特、玩偶和真实猫狗的尺寸，用来对照体型和检查算法。和你的档案分开，不参与修正。尺寸单位是厘米，由商家自己标注，没有实测过。</p>
    <div className="tiles">
      {Object.entries(data.kinds).map(([id, label]) => { const found = data.items.filter(item => item.kind === id); return <div key={id}><span>{label}</span><b>{found.length} 条</b><small>{Object.entries(options.species).map(([s, name]) => `${name} ${found.filter(item => item.species === s).length}`).join("，")}</small></div>; })}
      {GIRTHS.map(name => { const offs = [...checks.values()].flatMap(found => found[name] ? [Math.abs(found[name].off)] : []); return offs.length > 0 && <div key={name}><span>{data.sizes[name]}估算和标注相差</span><b>{(mean(offs) * 100).toFixed(0)}%</b><small>{offs.length} 张侧面图的平均</small></div>; })}
    </div>
    <div className="row">
      {missing.length > 0 && <button className="primary" disabled={Boolean(sending)} onClick={() => void download()}>{sending ? `正在下载 ${sending.done} / ${sending.total}` : `下载图片（${missing.length} 张）`}</button>}
      <a className="button" href="api/references.csv">导出表格</a>
    </div>
    <p className="dim">图片版权属于原网站，只存在这台电脑上供内部对照，请不要公开或商用。侧面图上的标点是 Claude 看图标的，没有人复核。</p>
    {message && <p role="alert" className="note">{message}</p>}
    <div className="filters">
      <Choice label="物种" choices={{ all: "全部", ...options.species }} value={species} onChange={setSpecies} />
      <Choice label="类别" choices={{ all: "全部", ...data.kinds }} value={kind} onChange={setKind} />
    </div>
    <p className="count">{shown.length} 条</p>
    <ul className="refs">{shown.map(item => {
      const found = checks.get(item.id)!, odd = item.kind === "live" ? [] : RATIOS.filter(([a, b]) => {
        const range = ranges.get(item.species + a), ratio = item.sizes[a] / item.sizes[b];
        return range && (ratio < range[0] || ratio > range[1]);
      });
      return <li key={item.id} className="card">
        {item.saved ? <img src={`api/references/${item.id}/image`} alt={`${item.name}的图片`} loading="lazy" /> : <span className="blank">{item.image ? "图片未下载" : "没有图片"}</span>}
        <div>
          <b>{item.name}</b>
          <small>{[options.species[item.species], item.breed, data.kinds[item.kind], item.pose].filter(Boolean).join(" · ")}</small>
          <dl>{Object.entries(data.sizes).filter(([name]) => item.sizes[name]).map(([name, label]) => <div key={name}><dt>{label}</dt><dd>{item.sizes[name]}{name === "weight" ? " 公斤" : ""}</dd></div>)}</dl>
          {GIRTHS.some(name => found[name]) && <p className="dim">算法估算：{GIRTHS.filter(name => found[name]).map(name => `${data.sizes[name]} ${found[name]!.value.toFixed(0)}（${percent(found[name]!.off)}）`).join("，")}</p>}
          {odd.length > 0 && <p className="dim">{odd.map(([a, b]) => `${data.sizes[a]}和${data.sizes[b]}`).join("、")}的比例超出了这里真狗的范围。</p>}
          {item.note && <p className="dim">{item.note}</p>}
          <a href={item.page} target="_blank" rel="noreferrer">{item.maker}</a>
        </div>
      </li>;
    })}</ul>
  </article>;
}
