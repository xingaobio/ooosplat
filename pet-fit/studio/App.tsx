import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AccuracyPage } from "./AccuracyPage";
import { ApiError, call, fileUrl, type Options, type PetSummary } from "./api";
import { ChartPage } from "./ChartPage";
import { ExchangePage } from "./ExchangePage";
import { Intake } from "./Intake";
import { PetPage } from "./PetPage";
import { ReferencePage } from "./ReferencePage";

type Page = "pets" | "sizes" | "accuracy" | "references" | "exchange";
const PAGES: [Page, string][] = [["pets", "档案"], ["sizes", "尺码表"], ["accuracy", "准确度"], ["references", "参考数据"], ["exchange", "导入导出"]];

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
        <a className="button primary" href="#pets/new">加入新的猫狗</a>
        <input type="search" placeholder="搜索编号、品种或毛型" aria-label="搜索" value={search} onChange={event => setSearch(event.target.value)} />
        {shown && <p className="count">{words ? `找到 ${shown.length} 只` : `共 ${shown.length} 只`}</p>}
        <ul>{shown?.map(pet => <li key={pet.id}><a href={`#pets/${pet.id}`} aria-current={pet.id === place.pet ? "true" : undefined}>
          {pet.cover ? <img src={fileUrl(pet.cover, "thumb.jpg")} alt="" loading="lazy" /> : <span className="blank" aria-hidden="true">{options.species[pet.species]}</span>}
          <span><b>{pet.code}</b><small>{[options.species[pet.species], pet.breed, options.coats[pet.coat]].filter(Boolean).join(" · ")}</small><small className="state">{describe(pet)}</small></span>
        </a></li>)}</ul>
      </aside>
      <main>{place.pet && place.pet !== "new" ? <PetPage key={place.pet} id={place.pet} options={options} onChanged={() => void refresh()} /> : pets && <Intake options={options} pets={pets} onChanged={() => void refresh()} />}</main>
    </div>}
    {place.page === "sizes" && <main className="wide"><ChartPage onChanged={() => void refresh()} /></main>}
    {place.page === "accuracy" && <main className="wide"><AccuracyPage options={options} /></main>}
    {place.page === "references" && <main className="wide"><ReferencePage options={options} /></main>}
    {place.page === "exchange" && <main className="wide"><ExchangePage options={options} onChanged={() => void refresh()} /></main>}
  </div>;
}

function describe(pet: PetSummary): string {
  if (pet.busy) return "正在处理";
  if (!pet.photos && !pet.videos) return pet.taped ? "还没有照片或视频" : "等待资料";
  if (pet.sizes.length) return pet.sizes.slice(0, 2).map(({ product, size, range }) => `${product} ${range ? range.map(end => end ?? "无").join("到") : size ?? "没有合适的"}`).join("，");
  if (pet.failed && !pet.measured) return "处理没有成功";
  if (!pet.measured) return pet.waiting ? "等待 3D 重建" : "没有可用的侧面照";
  return "还差一个真实长度";
}

export function Choice({ label, choices, value, onChange }: { label: string; choices: Record<string, string>; value: string; onChange: (value: string) => void }) {
  return <div className="choice" role="group" aria-label={label}><span>{label}</span><div>{Object.entries(choices).map(([id, name]) => <button type="button" key={id} aria-pressed={id === value} onClick={() => onChange(id)}>{name}</button>)}</div></div>;
}
