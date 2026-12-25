import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AccuracyPage } from "./AccuracyPage";
import { ApiError, call, fileUrl, type Options, type Pet, type PetSummary } from "./api";
import { ExchangePage } from "./ExchangePage";
import { PetPage } from "./PetPage";
import { ReferencePage } from "./ReferencePage";

type Page = "pets" | "accuracy" | "references" | "exchange";
const PAGES: [Page, string][] = [["pets", "档案"], ["accuracy", "准确度"], ["references", "参考数据"], ["exchange", "导入导出"]];

/** 地址栏记住位置，刷新后还在原处。 */
function readPlace(): { page: Page; pet?: string } {
  const [page, pet] = location.hash.slice(1).split("/");
  return { page: PAGES.some(([id]) => id === page) ? page as Page : "pets", pet: pet || undefined };
}

export function App() {
  const [gate, setGate] = useState<"checking" | "key" | "open" | "lost">("checking"), [options, setOptions] = useState<Options>(), [message, setMessage] = useState("");
  const enter = useCallback(async () => {
    try {
      const { needsKey } = await call<{ needsKey: boolean }>("session");
      if (needsKey) { setGate("key"); return; }
      setOptions(await call<Options>("options"));
      setGate("open");
    } catch (error) { setMessage((error as Error).message); setGate("lost"); }
  }, []);
  useEffect(() => { void enter(); }, [enter]);

  if (gate === "checking") return <p className="gate">正在打开…</p>;
  if (gate === "lost") return <div className="gate"><p role="alert">{message}</p><button onClick={() => void enter()}>重试</button></div>;
  if (gate === "key") return <SignIn onDone={() => void enter()} />;
  return options && <Studio options={options} onOptions={setOptions} />;
}

function SignIn({ onDone }: { onDone: () => void }) {
  const [key, setKey] = useState(""), [message, setMessage] = useState("");
  const send = async (event: FormEvent) => { event.preventDefault(); try { await call("session", "POST", { key }); onDone(); } catch (error) { setMessage((error as Error).message); } };
  return <form className="gate" onSubmit={event => void send(event)}><h1>猫狗数据平台</h1><label>口令<input type="password" autoComplete="current-password" autoFocus value={key} onChange={event => setKey(event.target.value)} /></label><button className="primary">进入</button>{message && <p role="alert">{message}</p>}</form>;
}

function Studio({ options, onOptions }: { options: Options; onOptions: (options: Options) => void }) {
  const [place, setPlace] = useState(readPlace), [pets, setPets] = useState<PetSummary[]>(), [search, setSearch] = useState(""), [message, setMessage] = useState("");
  useEffect(() => { const moved = () => setPlace(readPlace()); addEventListener("hashchange", moved); return () => removeEventListener("hashchange", moved); }, []);
  const refresh = useCallback(async () => {
    try { setPets(await call<PetSummary[]>("pets")); setMessage(""); } catch (error) { if (error instanceof ApiError && error.status === 401) location.reload(); setMessage((error as Error).message); }
  }, []);
  useEffect(() => { void refresh(); const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 5000); return () => clearInterval(timer); }, [refresh]);
  // 装好缺的程序后提示会自己消失。
  useEffect(() => {
    if (!options.missing.side.length && !options.missing.scan.length) return;
    const timer = setInterval(() => { if (!document.hidden) call<Options>("options").then(onOptions, () => undefined); }, 15000);
    return () => clearInterval(timer);
  }, [options, onOptions]);

  const words = search.trim().toLowerCase(), shown = pets?.filter(pet => !words || [pet.code, pet.breed, options.species[pet.species], options.coats[pet.coat]].some(text => text.toLowerCase().includes(words)));
  return <div className="studio" data-open={place.page !== "pets" || Boolean(place.pet)}>
    <header><h1>猫狗数据平台</h1><nav>{PAGES.map(([id, label]) => <a key={id} href={`#${id}`} aria-current={place.page === id ? "page" : undefined}>{label}</a>)}</nav></header>
    {message && <p role="alert" className="banner">{message}</p>}
    {place.page === "pets" && <div className="pets">
      <aside>
        <NewPet options={options} onCreated={id => { void refresh(); location.hash = `pets/${id}`; }} />
        <input type="search" placeholder="搜索编号、品种或毛型" aria-label="搜索" value={search} onChange={event => setSearch(event.target.value)} />
        {shown && <p className="count">{words ? `找到 ${shown.length} 只` : `共 ${shown.length} 只`}</p>}
        <ul>{shown?.map(pet => <li key={pet.id}><a href={`#pets/${pet.id}`} aria-current={pet.id === place.pet ? "true" : undefined}>
          {pet.cover ? <img src={fileUrl(pet.cover, "thumb.jpg")} alt="" loading="lazy" /> : <span className="blank" aria-hidden="true">{options.species[pet.species]}</span>}
          <span><b>{pet.code}</b><small>{[options.species[pet.species], pet.breed, options.coats[pet.coat]].filter(Boolean).join(" · ")}</small><small className="state">{describe(pet)}</small></span>
        </a></li>)}</ul>
      </aside>
      <main>{place.pet ? <PetPage key={place.pet} id={place.pet} options={options} onChanged={() => void refresh()} /> : pets && <Welcome empty={!pets.length} />}</main>
    </div>}
    {place.page === "accuracy" && <main className="wide"><AccuracyPage options={options} /></main>}
    {place.page === "references" && <main className="wide"><ReferencePage options={options} /></main>}
    {place.page === "exchange" && <main className="wide"><ExchangePage options={options} pets={pets ?? []} onChanged={() => void refresh()} /></main>}
  </div>;
}

function describe(pet: PetSummary): string {
  if (pet.busy) return "正在处理";
  if (!pet.photos && !pet.videos) return pet.taped ? "还没有照片或视频" : "等待资料";
  if (pet.unchecked) return "标点待确认";
  if (pet.failed && !pet.measured) return "处理没有成功";
  if (!pet.measured) return pet.waiting ? "等待 3D 重建" : "没有可用的侧面照";
  return pet.taped ? `已量 ${pet.taped} 项` : "等待软尺数据";
}

function NewPet({ options, onCreated }: { options: Options; onCreated: (id: string) => void }) {
  const [open, setOpen] = useState(false), [fields, setFields] = useState({ code: "", species: "dog", breed: "", coat: "short" }), [message, setMessage] = useState("");
  const set = (patch: Partial<typeof fields>) => setFields(now => ({ ...now, ...patch }));
  const send = async (event: FormEvent) => {
    event.preventDefault();
    try { const pet = await call<Pet>("pets", "POST", fields); setFields(now => ({ ...now, code: "", breed: "" })); setOpen(false); setMessage(""); onCreated(pet.id); } catch (error) { setMessage((error as Error).message); }
  };
  if (!open) return <button className="primary" onClick={() => setOpen(true)}>新建档案</button>;
  return <form className="new" onSubmit={event => void send(event)}>
    <label>编号或名字<input autoFocus required maxLength={60} value={fields.code} onChange={event => set({ code: event.target.value })} /></label>
    <Choice label="物种" choices={options.species} value={fields.species} onChange={species => set({ species })} />
    <Choice label="毛型" choices={options.coats} value={fields.coat} onChange={coat => set({ coat })} />
    <label>品种（可不填）<input maxLength={60} value={fields.breed} onChange={event => set({ breed: event.target.value })} /></label>
    <div className="row"><button className="primary">建立</button><button type="button" onClick={() => setOpen(false)}>取消</button></div>
    {message && <p role="alert" className="note">{message}</p>}
  </form>;
}

export function Choice({ label, choices, value, onChange }: { label: string; choices: Record<string, string>; value: string; onChange: (value: string) => void }) {
  return <div className="choice" role="group" aria-label={label}><span>{label}</span><div>{Object.entries(choices).map(([id, name]) => <button type="button" key={id} aria-pressed={id === value} onClick={() => onChange(id)}>{name}</button>)}</div></div>;
}

function Welcome({ empty }: { empty: boolean }) {
  return <div className="welcome"><h2>{empty ? "先建一份档案" : "从左边选一只"}</h2>
    <ol>
      <li><b>上传</b>：正侧面站直的照片，或者绕着拍一圈的视频。</li>
      <li><b>填软尺尺寸</b>：背长必填，它决定真实大小。胸围、颈围、腰围用来检验估算准不准。</li>
      <li><b>确认标点</b>：看一眼自动标的点对不对，拖动改好再保存。</li>
      <li><b>看准确度</b>：累积 10 只以上后，一键更新修正，以后的估算会更准。</li>
    </ol>
    <p>已经有很多资料时，去<a href="#exchange">导入导出</a>一次导入。</p></div>;
}
