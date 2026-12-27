import { useCallback, useEffect, useRef, useState } from "react";
import { ACCEPT, PHOTOS, accepted, average, call, fileUrl, parseNumbers, uploadAll, type Guess, type Media, type Options, type Pet, type PetFields, type PetRecord, type Run, type Sending } from "./api";
import { Choice } from "./App";
import { Marker } from "./Marker";
import { ModelView } from "./ModelView";

const STAGES: Record<string, string> = { frames: "挑选画面", cameras: "计算拍摄位置", cutout: "抠图", train: "生成 3D 模型", finish: "整理模型" };

export function PetPage({ id, options, onChanged }: { id: string; options: Options; onChanged: () => void }) {
  const [pet, setPet] = useState<Pet>(), [chosen, setChosen] = useState<string>(), [message, setMessage] = useState(""), [editing, setEditing] = useState(false);
  const refresh = useCallback(async () => { try { setPet(await call<Pet>(`pets/${id}`)); } catch (error) { setMessage((error as Error).message); } }, [id]);
  useEffect(() => { void refresh(); }, [refresh]);
  const busy = pet?.records.some(record => record.runs.some(run => run.state === "running" || run.state === "queued"));
  useEffect(() => { if (!busy) return; const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 2000); return () => clearInterval(timer); }, [busy, refresh]);

  /** 所有修改都走这里：成功后用服务返回的内容更新，失败时说明原因。 */
  const act = useCallback(async (path: string, method: string, body?: unknown): Promise<boolean> => {
    try {
      const next = await call<Pet | undefined>(path, method, body);
      if (next && "records" in next) setPet(next); else await refresh();
      setMessage(""); onChanged();
      return true;
    } catch (error) { setMessage((error as Error).message); return false; }
  }, [refresh, onChanged]);

  if (!pet) return <p className={message ? "note" : ""}>{message || "正在读取…"}</p>;
  const record = pet.records.find(item => item.id === chosen) ?? pet.records[0];
  const remove = async () => { try { await call(`pets/${id}`, "DELETE"); onChanged(); location.hash = "pets"; } catch (error) { setMessage((error as Error).message); } };
  return <article>
    <a className="back" href="#pets">返回列表</a>
    <div className="title"><h2>{pet.code}</h2><p>{[options.species[pet.species], pet.breed, pet.sex && options.sexes[pet.sex], options.coats[pet.coat], pet.birth && `${pet.birth} 出生`].filter(Boolean).join(" · ")}</p><button onClick={() => setEditing(!editing)} aria-expanded={editing}>{editing ? "收起" : "修改资料"}</button></div>
    <Judged pet={pet} options={options} onPick={fields => void act(`pets/${id}`, "PATCH", fields)} />
    {editing && <Fields pet={pet} options={options} onSave={async fields => { if (await act(`pets/${id}`, "PATCH", fields)) setEditing(false); }} onDelete={remove} />}
    {message && <p role="alert" className="note bad">{message}</p>}
    <div className="records" role="group" aria-label="采集记录">
      {pet.records.map(item => <button key={item.id} aria-pressed={item === record} onClick={() => setChosen(item.id)}>{item.date}</button>)}
      <button className="plain" onClick={() => void act(`pets/${id}/records`, "POST", {})}>加一次采集</button>
    </div>
    <RecordView key={record.id} {...{ pet, record, options, act, refresh }} only={pet.records.length === 1} />
  </article>;
}

/** 自动判断的说明。没认准的给几个候选，点一下就行。 */
function Judged({ pet, options, onPick }: { pet: Pet; options: Options; onPick: (fields: Partial<PetFields>) => void }) {
  const looked = "breeds" in pet.guess, unsure = looked ? pet.unsure ?? [] : [], busy = pet.records.some(record => record.runs.some(run => run.kind === "side" && (run.state === "queued" || run.state === "running")));
  if (!pet.auto.length || busy) return null;
  if (!looked) return pet.records.some(record => record.media.length) ? <div className="note"><p>没能自动判断，请选一下，毛型会影响尺寸。</p><div className="filters"><Choice label="物种" choices={options.species} value={pet.auto.includes("species") ? "" : pet.species} onChange={species => onPick({ species: species as PetFields["species"] })} /><Choice label="毛型" choices={options.coats} value={pet.auto.includes("coat") ? "" : pet.coat} onChange={coat => onPick({ coat: coat as PetFields["coat"] })} /></div></div> : null;
  if (!unsure.length) return <p className="dim">{pet.auto.includes("breed") ? "品种和毛型是自动判断的，不对就点“修改资料”。" : "没有改过的资料是自动判断的。"}</p>;
  const near = (pet.guess as Guess).breeds.map(([name]) => options.breeds.find(breed => breed.name === name)!).filter(Boolean);
  return <div className="note"><p>{unsure.includes("species") ? "没认准是什么猫狗，请选一个最像的。" : unsure.includes("coat") ? "没认准品种和毛型，请选一个最像的，毛型会影响尺寸。" : `品种没认准，毛型按“${options.coats[pet.coat]}”算。是下面哪一种？`}</p>
    <div className="row">{near.map(({ name, species, coat }) => <button key={name} onClick={() => onPick({ species, breed: name, coat })}>{name}</button>)}{unsure.includes("species") || unsure.includes("coat") ? <span className="dim">都不是就点“修改资料”</span> : <button onClick={() => onPick({ breed: "混种" })}>都不是，混种</button>}</div></div>;
}

function Fields({ pet, options, onSave, onDelete }: { pet: Pet; options: Options; onSave: (fields: PetFields) => void; onDelete: () => void }) {
  const { code, species, breed, sex, birth, coat, notes } = pet, [fields, setFields] = useState<PetFields>({ code, species, breed, sex, birth, coat, notes }), [sure, setSure] = useState(false);
  const set = (patch: Partial<PetFields>) => setFields(now => ({ ...now, ...patch }));
  return <form className="card fields" onSubmit={event => { event.preventDefault(); onSave(fields); }}>
    <label>编号或名字<input required maxLength={60} value={fields.code} onChange={event => set({ code: event.target.value })} /></label>
    <label>品种<input maxLength={60} list="breeds" value={fields.breed} onChange={event => { const known = options.breeds.find(breed => breed.name === event.target.value); set({ breed: event.target.value, ...known && { species: known.species, coat: known.coat } }); }} /></label>
    <datalist id="breeds">{options.breeds.map(breed => <option key={breed.name} value={breed.name} />)}</datalist>
    <label>出生日期<input type="date" value={fields.birth} onChange={event => set({ birth: event.target.value })} /></label>
    <Choice label="物种" choices={options.species} value={fields.species} onChange={value => set({ species: value as PetFields["species"] })} />
    <Choice label="性别" choices={options.sexes} value={fields.sex} onChange={value => set({ sex: value })} />
    <Choice label="毛型" choices={options.coats} value={fields.coat} onChange={value => set({ coat: value as PetFields["coat"] })} />
    <label className="full">备注<textarea rows={2} maxLength={2000} value={fields.notes} onChange={event => set({ notes: event.target.value })} /></label>
    <div className="row full"><button className="primary">保存</button>{sure ? <><span>会删除全部照片、视频和尺寸，不能恢复。</span><button type="button" className="danger" onClick={onDelete}>确定删除</button><button type="button" onClick={() => setSure(false)}>不删</button></> : <button type="button" className="danger" onClick={() => setSure(true)}>删除这份档案</button>}</div>
  </form>;
}

interface RecordProps { pet: Pet; record: PetRecord; options: Options; only: boolean; act: (path: string, method: string, body?: unknown) => Promise<boolean>; refresh: () => Promise<void> }

function RecordView({ pet, record, options, only, act, refresh }: RecordProps) {
  const [marking, setMarking] = useState<string>(), [sure, setSure] = useState(false), path = `records/${record.id}`;
  const sides = record.media.map(media => ({ media, run: latest(record.runs, run => run.media === media.id && run.kind === "side") }));
  const open = sides.find(item => item.media.id === marking);
  return <>
    <div className="columns">
      <div className="stack"><section className="card">
        <h3>照片和视频</h3>
        <Uploader record={record.id} options={options} onDone={refresh} />
        <MediaList {...{ sides, record, options, act }} onMark={setMarking} />
      </section>
      <ModelView pet={pet} record={record} /></div>
      <div className="stack"><Advice pet={pet} record={record} />
      <section className="card">
        <h3>尺寸</h3>
        <div className="meta">
          <label>体重（公斤）<input inputMode="decimal" defaultValue={record.weight ?? ""} onBlur={event => { const text = event.target.value.trim(); if (text !== String(record.weight ?? "")) void act(path, "PATCH", { weight: text || null }); }} /></label>
          {pet.species === "dog" && !record.weight && !record.measurements.chest?.length && <p className="dim">填了体重，不用照片也能估胸围，误差约 6%。</p>}
        </div>
        <Sizes {...{ pet, record, options, act }} />
        <div className="meta">
          <label>采集日期<input type="date" defaultValue={record.date} onBlur={event => { if (event.target.value && event.target.value !== record.date) void act(path, "PATCH", { date: event.target.value }); }} /></label>
          <Choice label="当时的毛" choices={options.furs} value={record.fur} onChange={fur => void act(path, "PATCH", { fur })} />
          <label className="full">备注<input defaultValue={record.notes} placeholder="例如：刚剪过毛、拍的时候在动" onBlur={event => { if (event.target.value !== record.notes) void act(path, "PATCH", { notes: event.target.value }); }} /></label>
          <label className="check full"><input type="checkbox" checked={record.include} onChange={event => void act(path, "PATCH", { include: event.target.checked })} />用这次的数据修正估算</label>
          {!only && <div className="row full">{sure ? <><button className="danger" onClick={() => void act(path, "DELETE")}>确定删除这次采集</button><button onClick={() => setSure(false)}>不删</button></> : <button className="danger" onClick={() => setSure(true)}>删除这次采集</button>}</div>}
        </div>
      </section></div>
    </div>
    {open?.run && <Marker key={open.media.id} media={open.media} run={open.run} onClose={() => setMarking(undefined)} onSaved={async () => { await refresh(); setMarking(undefined); }} />}
  </>;
}

/** 推荐尺码，以及还差什么才能更准。 */
function Advice({ pet, record }: { pet: Pet; record: PetRecord }) {
  if (!record.sizes.length) return null;
  const taped = Boolean(record.measurements.chest?.length), weighed = record.estimates.best.chest?.method === "weight", wide = record.sizes.some(item => item.range), end = (size: string | null) => size ?? "没有合适的";
  return <section className="card"><h3>推荐尺码</h3>
    <dl className="advice">{record.sizes.map(({ product, size, range, notes }) => <div key={product}><dt>{product}</dt><dd><b>{range ? `${end(range[0])} 到 ${end(range[1])}` : end(size)}</b>{range && <small>最可能是 {end(size)}</small>}{notes.map(text => <small key={text}>{text}</small>)}</dd></div>)}</dl>
    <p className="dim">{taped ? "按软尺胸围选的。" : `${weighed ? "按体重推出的胸围选的。" : "按照片估算的胸围选的，已经扣掉毛厚。"}${wide ? "量一次胸围就能定下来。" : "下单前最好量一次胸围。"}`}{!pet.ownCharts && <>用的是临时尺码表，<a href="#sizes">换成自家的</a>。</>}</p>
  </section>;
}

const latest = (runs: Run[], match: (run: Run) => boolean) => runs.filter(match).at(-1);

function Uploader({ record, options, onDone }: { record: string; options: Options; onDone: () => Promise<void> }) {
  const [sending, setSending] = useState<Sending>(), [problems, setProblems] = useState<string[]>([]), [over, setOver] = useState(false);
  const send = async (list: FileList | null, view = "") => {
    const files = [...list ?? []];
    if (!files.length || sending) return;
    const good = files.filter(file => accepted(file.name) && file.size <= options.maxFileBytes);
    const skipped = files.filter(file => !good.includes(file)).map(file => `${file.name}：${accepted(file.name) ? "文件太大" : "不支持这种格式"}。`);
    setProblems([]);
    const found = await uploadAll(record, good, setSending, view);
    setSending(undefined); setProblems([...skipped, ...found]);
    await onDone();
  };
  return <>
    <label className="drop" data-over={over} onDragOver={event => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={event => { event.preventDefault(); setOver(false); void send(event.dataTransfer.files); }}>
      {sending ? <>正在上传 {sending.done + 1} / {sending.total}：{sending.name}<progress value={sending.share} /></> : <><b>选择或拖入照片、视频</b><small>正侧面拍一张，再从背上往下拍一张量胸宽。视频请绕着拍一圈，20 到 60 秒。</small></>}
      <input type="file" multiple accept={ACCEPT} disabled={Boolean(sending)} onChange={event => { void send(event.target.files); event.target.value = ""; }} />
    </label>
    <div className="row"><label className="button">传俯拍照，量胸宽<input type="file" multiple accept={PHOTOS} disabled={Boolean(sending)} onChange={event => { void send(event.target.files, "top"); event.target.value = ""; }} /></label></div>
    {problems.length > 0 && <ul className="note" role="status">{problems.map(text => <li key={text}>{text}</li>)}</ul>}
  </>;
}

function MediaList({ sides, record, options, act, onMark }: { sides: { media: Media; run?: Run }[]; record: PetRecord; options: Options; act: RecordProps["act"]; onMark: (id: string) => void }) {
  const [removing, setRemoving] = useState<string>();
  const photos = sides.filter(({ media }) => media.kind === "photo").length, set = latest(record.runs, run => run.kind === "scan" && run.media === null);
  const scanText = (run: Run) => run.state === "queued" ? options.missing.scan.length ? `3D 重建在等待安装：${options.missing.scan.join("、")}` : "3D 重建排队中" : run.state === "running" ? `3D 重建：${STAGES[run.stage] ?? "准备"} ${Math.round(run.progress * 100)}%` : run.state === "failed" ? `3D 重建没有成功：${run.error}` : run.result.note || "3D 模型已做好";
  return <>
    <ul className="media">{sides.map(({ media, run }) => {
      const scan = latest(record.runs, item => item.kind === "scan" && item.media === media.id), result = run?.result, ready = run?.state === "done" && result?.width;
      const state = !run || run.state === "queued" ? options.missing.side.length ? `等待安装：${options.missing.side.join("、")}` : "排队中" : run.state === "running" ? "正在识别" : run.state === "failed" ? run.error : result?.view === "top" ? result.share ? `俯拍照，用来量胸宽${result.checked ? "，标点已确认" : ""}` : "俯拍照，请标出胸宽" : result?.checked ? "标点已确认" : result?.raw ? "已自动标点" : result?.note;
      return <li key={media.id}>
        <button className="thumb" disabled={!ready} onClick={() => onMark(media.id)} aria-label={`检查 ${media.name} 的标点`}><img src={fileUrl(media.id, "thumb.jpg", run?.id)} alt="" loading="lazy" />{media.kind === "video" && <i>视频</i>}</button>
        <div><b title={media.name}>{media.name}</b><p>{state}</p>{scan && <p>{scanText(scan)}</p>}
          <div className="row">
            {ready && <button onClick={() => onMark(media.id)}>{result?.checked ? "查看标点" : result?.raw || result?.share ? "检查标点" : "手动标点"}</button>}
            {(run?.state === "failed" || scan?.state === "failed") && <button onClick={() => void act(`media/${media.id}/redo`, "POST")}>重试</button>}
            {removing === media.id ? <><button className="danger" onClick={() => void act(`media/${media.id}`, "DELETE")}>确定删除</button><button onClick={() => setRemoving(undefined)}>不删</button></> : <><a className="button" href={`api/media/${media.id}/original`}>原文件</a><button onClick={() => setRemoving(media.id)}>删除</button></>}
          </div>
        </div>
      </li>;
    })}</ul>
    {(photos >= 20 || set) && <div className="note">{set ? <p>用全部照片做的{scanText(set)}</p> : <p>已有 {photos} 张照片。如果是绕着同一姿势拍的，可以做 3D 重建。</p>}{(!set || set.state === "done" || set.state === "failed") && <button onClick={() => void act(`records/${record.id}/reconstruct`, "POST")}>{set ? "重新重建" : "用这些照片重建 3D"}</button>}</div>}
  </>;
}

/** 胸围是由胸深和胸宽算的，侧面照只看得见胸深。 */
function WidthNote({ width: { from, ratio }, breed }: { width: PetRecord["estimates"]["width"]; breed: string }) {
  if (from === "top") return <p className="dim">胸宽是从俯拍照量的，是胸深的 {ratio.toFixed(2)} 倍。</p>;
  return <p className="note">{from === "breed" ? `胸宽按${breed}的一般体型估，是胸深的 ${ratio.toFixed(2)} 倍。` : `胸宽按一般体型估，是胸深的 ${ratio.toFixed(2)} 倍。胸特别宽或特别窄的，胸围会不准。`}让它站直，从背的正上方往下拍一张，用“传俯拍照”传上来就能量出胸宽。</p>;
}

function Sizes({ pet, record, options, act }: { pet: Pet; record: PetRecord; options: Options; act: RecordProps["act"] }) {
  const { estimates, measurements, warnings } = record, scales: string[] = Object.values(estimates.scale), hasRaw = record.runs.some(run => run.result.raw);
  return <>
    {hasRaw && !scales.length && <p className="note">比例已经算好，{pet.species === "dog" ? <>还差体重或一个真实长度。填<b>体重</b>，或用软尺量<b>胸围</b>或<b>背长</b>，</> : <>还差一个真实长度。用软尺量<b>胸围</b>或<b>背长</b>，</>}填一个就行，其他尺寸会立刻算出来。下次拍照时放一张<a href="api/ruler.pdf" target="_blank" rel="noreferrer">比例标记</a>，就不用量了。</p>}
    {scales.includes("ruler") && <p className="dim">真实大小来自照片里的比例标记。</p>}
    {scales.includes("weight") && <p className="note">胸围是按体重推的，其他尺寸再按照片里的比例换算，误差较大。量一次胸围会准很多。</p>}
    {hasRaw && !measurements.chest?.length && (!estimates.best.chest || estimates.best.chest.method === "photo") && <WidthNote width={estimates.width} breed={pet.breed} />}
    <table className="sizes"><thead><tr><th>部位</th><th>软尺（厘米）</th><th>估算</th><th>相差</th></tr></thead>
      <tbody>{options.dimensions.map(dimension => {
        const tape = average(measurements[dimension.name]), found = estimates.best[dimension.name], base = scales.includes(dimension.name);
        return <tr key={dimension.name}><th scope="row">{dimension.label}<small>{dimension.hint}</small></th>
          <td><SizeInput {...{ dimension, act }} record={record.id} values={measurements[dimension.name]} /></td>
          <td>{found ? <><b>{found.value.toFixed(1)}</b> ±{(2 * found.sigma).toFixed(1)}<small>{options.methods[found.method]}</small></> : base ? <small>用作真实大小</small> : dimension.estimated ? <span className="dim">—</span> : <small>只记录</small>}</td>
          <td>{found && tape !== undefined ? signed(found.value - tape) : <span className="dim">—</span>}</td></tr>;
      })}</tbody></table>
    <p className="dim">量了两次就都填，用空格隔开，例如“54 54.5”。估算不会使用同一部位的软尺值，所以“相差”就是真实误差。</p>
    {warnings.length > 0 && <ul className="note bad">{warnings.map(text => <li key={text}>{text}</li>)}</ul>}
  </>;
}

export const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(1)}`;

function SizeInput({ dimension, record, values, act }: { dimension: Options["dimensions"][number]; record: string; values?: number[]; act: RecordProps["act"] }) {
  const saved = values?.join(" ") ?? "", [text, setText] = useState(saved), before = useRef(saved);
  // 服务端的值变了（例如导入表格）而用户没有在改时，跟着更新。
  useEffect(() => { if (text === before.current) setText(saved); before.current = saved; }, [saved, text]);
  const numbers = parseNumbers(text), bad = !numbers || numbers.some(value => value < dimension.low || value > dimension.high);
  const save = () => { if (!bad && numbers!.join(" ") !== saved) void act(`records/${record}`, "PATCH", { measurements: { [dimension.name]: numbers } }); };
  return <><input inputMode="decimal" aria-label={`${dimension.label}，软尺`} value={text} aria-invalid={bad} onChange={event => setText(event.target.value)} onBlur={save} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} />{bad && <small className="wrong">请填 {dimension.low} 到 {dimension.high}</small>}</>;
}
