import { useEffect, useState } from "react";
import { call, type Calibration, type Options } from "./api";
import { signed } from "./PetPage";

const percent = (value: number | null) => value === null ? "—" : `${value.toFixed(1)}%`;
const when = (seconds: number) => new Date(seconds * 1000).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" });

export function AccuracyPage({ options }: { options: Options }) {
  const [data, setData] = useState<Calibration>(), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  const run = async (path = "calibration", method = "GET", body?: unknown) => { setBusy(true); try { setData(await call<Calibration>(path, method, body)); setMessage(""); } catch (error) { setMessage((error as Error).message); } finally { setBusy(false); } };
  useEffect(() => { void run(); }, []);
  if (!data) return <p className={message ? "note" : ""}>{message || "正在计算…"}</p>;
  const label = (name: string) => options.dimensions.find(item => item.name === name)?.label ?? name, better = data.percent.plain !== null && data.percent.retrained !== null && data.percent.retrained < data.percent.plain;
  return <article>
    <h2>准确度</h2>
    <p className="lead">把软尺尺寸和估算对比，算出误差，再用这些数据修正以后的估算。</p>
    {message && <p role="alert" className="note bad">{message}</p>}
    {!data.count ? <p className="note">还没有可以对比的数据。一只猫或狗要有：确认过标点的侧面照（或做好的 3D 重建）、软尺背长，以及至少一项其他软尺尺寸。</p> : <>
      <div className="tiles">
        <div><span>参与对比</span><b>{data.pets} 只</b><small>{data.count} 组尺寸</small></div>
        <div><span>不修正的平均误差</span><b>{percent(data.percent.plain)}</b><small>用初始经验值</small></div>
        <div><span>修正后的平均误差</span><b>{percent(data.percent.retrained)}</b><small>检验每只时不用它自己的数据</small></div>
        {data.active !== null && <div><span>启用的版本在新数据上</span><b>{percent(data.percent.fresh)}</b><small>{data.newPets ? `启用后新增 ${data.newPets} 只` : "启用后还没有新增"}</small></div>}
      </div>
      <section className="card">
        <h3>更新修正</h3>
        <p>{!data.allowed ? `至少要 ${data.least} 只才能更新，现在有 ${data.pets} 只。` : !better ? "用现有数据修正后，误差没有变小，先不建议更新。" : data.enough ? "修正后误差更小，可以更新。" : `修正后误差更小，但只有 ${data.pets} 只，结果还不稳定。建议到 ${data.recommended} 只以上再正式使用。`}</p>
        <button className="primary" disabled={!data.allowed || busy} onClick={() => void run("calibration", "POST")}>用现有数据更新并启用</button>
        <label className="check"><input type="checkbox" checked={data.auto} disabled={busy} onChange={event => void run("calibration/automatic", "PUT", { on: event.target.checked })} />自动更新：满 {data.recommended} 只后，每多 3 只就重新算，更准才启用</label>
        <p className="dim">更新后，所有档案的估算立刻换算，不用重新处理照片。随时可以换回旧版本。</p>
        <ul className="versions">{[{ id: 0, active: data.active === null, text: "初始经验值", info: "没有用过实测数据" }, ...data.versions.map(v => ({ id: v.id, active: v.active, text: `第 ${v.id} 版`, info: `${when(v.created)}，${v.pets} 只，误差 ${percent(v.percent.plain)} 降到 ${percent(v.percent.retrained)}` }))].reverse().map(item => <li key={item.id}><b>{item.text}</b><span>{item.info}</span>{item.active ? <em>使用中</em> : <button disabled={busy} onClick={() => void run(`calibration/${item.id}/activate`, "POST")}>换成这版</button>}</li>)}</ul>
      </section>
      <section className="card"><h3>每只的估算和软尺</h3><Scatter data={data} options={options} label={label} /></section>
      <section className="card"><h3>各部位误差</h3>
        <div className="scroll"><table><thead><tr><th>物种</th><th>部位</th><th>方法</th><th>只数</th><th>不修正</th><th>修正后</th><th>修正后偏向</th></tr></thead>
          <tbody>{data.table.map(row => <tr key={`${row.species}${row.method}${row.name}`}><td>{options.species[row.species]}</td><td>{label(row.name)}</td><td>{options.methods[row.method]}</td><td>{row.pets}</td><td>{row.plain.mae.toFixed(1)} 厘米</td><td><b>{row.retrained.mae.toFixed(1)}</b> 厘米</td><td>{signed(row.retrained.bias)}</td></tr>)}</tbody></table></div>
        <p className="dim">误差是平均差多少厘米。偏向为正表示估算普遍偏大，为负表示偏小。</p>
      </section>
      <details className="card"><summary>修正参数</summary>
        <p>软尺值 = 系数 × 外轮廓 − 毛的蓬松厚度。围度会把厚度放大约 6.3 倍，直径放大 2 倍。猫和狗分开算。</p>
        <div className="scroll"><table><thead><tr><th>物种</th><th>参数</th><th>初始值</th><th>按现有数据</th></tr></thead><tbody>{data.parameters.map(p => <tr key={p.kind + p.species + p.what.join()}><td>{options.species[p.species]}</td><td>{p.kind === "k" ? `${options.methods[p.what[0] as "photo"]}，${label(p.what[1])}系数` : `${options.coats[p.what[0] as "short"]}厚度（厘米）`}</td><td>{p.start}</td><td>{p.value.toFixed(2)} ±{(2 * p.sigma).toFixed(2)}</td></tr>)}</tbody></table></div>
      </details>
    </>}
  </article>;
}

function Scatter({ data, options, label }: { data: Calibration; options: Options; label: (name: string) => string }) {
  const [near, setNear] = useState<number>(), top = Math.ceil(Math.max(...data.samples.flatMap(s => [s.tape, s.retrained])) / 20) * 20, W = 640, H = 420, left = 46, bottom = 40;
  const x = (v: number) => left + (v / top) * (W - left - 14), y = (v: number) => H - bottom - (v / top) * (H - bottom - 30), ticks = Array.from({ length: 5 }, (_, i) => (top * i) / 4), kinds = (["dog", "cat"] as const).filter(id => data.samples.some(s => s.species === id));
  const move = (event: React.PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect(), px = (event.clientX - box.left) / box.width * W, py = (event.clientY - box.top) / box.height * H;
    const best = data.samples.map((s, i) => [Math.hypot(x(s.tape) - px, y(s.retrained) - py), i]).sort((a, b) => a[0] - b[0])[0];
    setNear(best && best[0] < 24 ? best[1] : undefined);
  };
  const chosen = near === undefined ? undefined : data.samples[near];
  return <div className="chart">
    {kinds.length > 1 && <div className="legend">{kinds.map(id => <span key={id}><i data-species={id} />{options.species[id]}</span>)}</div>}
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="横轴软尺，纵轴修正后的估算。点越靠近斜线越准。数字见下表。" onPointerMove={move} onPointerLeave={() => setNear(undefined)}>
      {ticks.map(v => <g key={v}><line className="grid" x1={left} x2={W - 14} y1={y(v)} y2={y(v)} /><text x={left - 8} y={y(v) + 4} textAnchor="end">{v}</text><text x={x(v)} y={H - bottom + 18} textAnchor="middle">{v}</text></g>)}
      <line className="same" x1={x(0)} y1={y(0)} x2={x(top)} y2={y(top)} />
      <text x={(W + left) / 2} y={H - 4} textAnchor="middle">软尺（厘米）</text><text x={0} y={14}>估算（厘米）</text>
      {data.samples.map((s, i) => <circle key={i} data-species={s.species} cx={x(s.tape)} cy={y(s.retrained)} r={i === near ? 7 : 4.5} />)}
    </svg>
    <p className="dim" aria-live="polite">{chosen ? <><b>{chosen.code}</b>，{label(chosen.name)}（{options.methods[chosen.method]}）：软尺 {chosen.tape.toFixed(1)}，修正后估算 {chosen.retrained.toFixed(1)}，不修正 {chosen.plain.toFixed(1)}</> : "点越靠近斜线越准。把指针放到点上看是哪一只。"}</p>
  </div>;
}
