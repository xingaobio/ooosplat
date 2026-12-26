import { useEffect, useState, type ClipboardEvent } from "react";
import { call } from "./api";

type Row = Record<string, string | number | null>;
interface Chart { kind: "harness" | "clothes"; name: string; rows: Row[] }
interface Charts { own: boolean; charts: Chart[] }

const KINDS = { harness: "胸背", clothes: "衣服" };
const COLUMNS: Record<Chart["kind"], [string, string][]> = {
  harness: [["size", "尺码"], ["chestLow", "胸围从"], ["chestHigh", "到"], ["neckLow", "颈围从"], ["neckHigh", "到"]],
  clothes: [["size", "尺码"], ["chest", "胸部内围"], ["neck", "颈部内围"], ["length", "衣长"]],
};

/** Excel 里复制的几行几列，从点中的格子开始填，行数不够就加。 */
export function paste(rows: Row[], columns: string[], row: number, column: number, text: string): Row[] {
  const cells = text.replace(/\r/g, "").replace(/\n+$/, "").split("\n").map(line => line.split("\t")), out = rows.map(item => ({ ...item }));
  cells.forEach((line, y) => { out[row + y] ??= {}; line.forEach((cell, x) => { if (columns[column + x]) out[row + y][columns[column + x]] = cell.trim(); }); });
  return out;
}

export function ChartPage({ onChanged }: { onChanged: () => void }) {
  const [own, setOwn] = useState(false), [charts, setCharts] = useState<Chart[]>(), [message, setMessage] = useState<{ text: string; bad: boolean }>(), [changed, setChanged] = useState(false);
  const run = async (method = "GET", body?: unknown, text?: string) => {
    try { const next = await call<Charts>("charts", method, body); setOwn(next.own); setCharts(next.charts); setChanged(false); setMessage(text ? { text, bad: false } : undefined); if (method !== "GET") onChanged(); } catch (error) { setMessage({ text: (error as Error).message, bad: true }); }
  };
  useEffect(() => { void run(); }, []);
  if (!charts) return <p className={message ? "note" : ""}>{message?.text ?? "正在读取…"}</p>;
  const edit = (next: Chart[]) => { setCharts(next); setChanged(true); setMessage(undefined); }, change = (at: number, patch: Partial<Chart>) => edit(charts.map((chart, i) => i === at ? { ...chart, ...patch } : chart));
  return <article>
    <h2>尺码表</h2>
    <p className="lead">推荐尺码用的是这里的表。改完保存，所有档案马上重新推荐。单位都是厘米。</p>
    {!own && <p className="note">现在是参考公开尺码拟的<b>临时尺码表</b>，不是你家的商品。请换成自家的，再拿推荐结果去用。</p>}
    {charts.map((chart, at) => {
      const columns = COLUMNS[chart.kind];
      return <section className="card" key={at}>
        <div className="head"><h3>{KINDS[chart.kind]}</h3><button onClick={() => edit(charts.filter((_, i) => i !== at))} disabled={charts.length === 1}>删除这款</button></div>
        <label>商品名<input value={chart.name} maxLength={60} onChange={event => change(at, { name: event.target.value })} /></label>
        <div className="scroll"><table className="chart-table"><thead><tr>{columns.map(([id, label]) => <th key={id}>{label}</th>)}<th /></tr></thead>
          <tbody>{chart.rows.map((row, y) => <tr key={y}>{columns.map(([id, label], x) => <td key={id}><input aria-label={`第 ${y + 1} 行，${label}`} inputMode={id === "size" ? undefined : "decimal"} value={row[id] ?? ""}
            onChange={event => change(at, { rows: chart.rows.map((item, i) => i === y ? { ...item, [id]: event.target.value } : item) })}
            onPaste={(event: ClipboardEvent) => { const text = event.clipboardData.getData("text"); if (/[\t\n]/.test(text.trim())) { event.preventDefault(); change(at, { rows: paste(chart.rows, columns.map(([name]) => name), y, x, text) }); } }} /></td>)}
            <td><button aria-label={`删除第 ${y + 1} 行`} disabled={chart.rows.length === 1} onClick={() => change(at, { rows: chart.rows.filter((_, i) => i !== y) })}>删除</button></td></tr>)}</tbody></table></div>
        <button onClick={() => change(at, { rows: [...chart.rows, {}] })}>加一行</button>
        <p className="dim">{chart.kind === "harness" ? "写适合的身体围度。颈围可以不填。" : "写衣服本身的内围和衣长，不是身体尺寸。颈部和衣长可以不填。"}尺码从小到大排。可以从 Excel 复制几行几列，点左上角的格子直接粘贴。</p>
      </section>;
    })}
    <div className="row">{(["harness", "clothes"] as const).map(kind => <button key={kind} onClick={() => edit([...charts, { kind, name: "", rows: [{}] }])}>加一款{KINDS[kind]}</button>)}</div>
    {message && <p role="status" className={message.bad ? "note bad" : "note"}>{message.text}</p>}
    <div className="row"><button className="primary" disabled={!changed} onClick={() => void run("PUT", { charts }, "已保存，推荐尺码已经更新。")}>保存</button>{changed && <button onClick={() => void run()}>放弃修改</button>}{own && !changed && <button onClick={() => void run("DELETE", undefined, "已换回临时尺码表。")}>换回临时尺码表</button>}</div>
  </article>;
}
