import { useMemo, useState } from "react";
import { accepted, call, uploadAll, type Options, type Pet, type PetSummary, type Sending } from "./api";
import { Choice } from "./App";

export function ExchangePage({ options, pets, onChanged }: { options: Options; pets: PetSummary[]; onChanged: () => void }) {
  const [message, setMessage] = useState<{ text: string; bad: boolean }>();
  const table = async (file?: File) => {
    if (!file) return;
    try {
      const { pets: made, updated } = await call<{ pets: number; updated: number }>("import", "POST", file);
      setMessage({ text: `已导入：新建 ${made} 只，更新 ${updated} 只。`, bad: false }); onChanged();
    } catch (error) { setMessage({ text: (error as Error).message, bad: true }); }
  };
  return <article>
    <h2>导入导出</h2>
    <section className="card"><h3>导入尺寸表格</h3>
      <p>下载模板，用 Excel 或 Numbers 填好，存成 CSV 再导入。编号相同的会更新，空格子不会清掉已有内容。有一行填错，整份都不会导入。</p>
      <div className="row"><a className="button" href="api/template.csv">下载模板</a><label className="button primary">选择 CSV<input type="file" accept=".csv,text/csv" onChange={event => { void table(event.target.files?.[0]); event.target.value = ""; }} /></label></div>
      {message && <p role="status" className={message.bad ? "note bad" : "note"}>{message.text}</p>}
    </section>
    <FolderImport {...{ options, pets, onChanged }} />
    <section className="card"><h3>导出</h3>
      <p>表格可以改完再导回来。数据集包含去掉定位信息的图片、抠图、标点、3D 模型和全部尺寸，用来以后训练自己的模型，不含原始照片和视频。</p>
      <div className="row"><a className="button" href="api/export.csv">导出表格</a><a className="button" href="api/export.zip">导出数据集</a></div>
    </section>
    <section className="card"><h3>备份</h3><p>所有内容都在这台电脑的一个文件夹里。先关掉平台，再把整个文件夹拷走，就是完整备份：</p><code>{options.data}</code></section>
  </article>;
}

/** 选一个大文件夹，里面每只一个子文件夹，子文件夹的名字就是编号。 */
function FolderImport({ options, pets, onChanged }: { options: Options; pets: PetSummary[]; onChanged: () => void }) {
  const [files, setFiles] = useState<File[]>([]), [species, setSpecies] = useState("dog"), [coat, setCoat] = useState("short"), [now, setNow] = useState<{ code: string; at: number; sending?: Sending }>(), [done, setDone] = useState<string[]>();
  const { groups, loose } = useMemo(() => {
    const groups = new Map<string, File[]>();
    let loose = 0;
    for (const file of files) {
      const parts = file.webkitRelativePath.split("/");
      if (parts.length < 3 || !accepted(file.name) || file.size > options.maxFileBytes) { if (!file.name.startsWith(".")) loose++; continue; }
      groups.set(parts[1], [...groups.get(parts[1]) ?? [], file]);
    }
    return { groups, loose };
  }, [files, options]);
  const known = new Map(pets.map(pet => [pet.code.toLowerCase(), pet.id])), fresh = [...groups.keys()].filter(code => !known.has(code.toLowerCase())).length;
  const start = async () => {
    const problems: string[] = [];
    let sent = 0;
    for (const [at, [code, list]] of [...groups].entries()) {
      setNow({ code, at });
      try {
        const id = known.get(code.toLowerCase()), pet = id ? await call<Pet>(`pets/${id}`) : await call<Pet>("pets", "POST", { code, species, coat });
        const found = await uploadAll(pet.records[0].id, list, sending => setNow({ code, at, sending }));
        sent += list.length - found.length; problems.push(...found.map(text => `${code}：${text}`));
      } catch (error) { problems.push(`${code}：${(error as Error).message}`); }
      onChanged();
    }
    setNow(undefined); setFiles([]); setDone([`已上传 ${sent} 个文件，正在后台处理。`, ...problems]);
  };
  return <section className="card"><h3>导入照片和视频文件夹</h3>
    <p>每只猫或狗放一个子文件夹，用编号或名字命名，例如“全部资料 / 旺财 / 照片.jpg”。和表格里的编号一致时会自动对上。</p>
    <label className="button">选择大文件夹<input type="file" disabled={Boolean(now)} ref={input => input?.setAttribute("webkitdirectory", "")} onChange={event => { setFiles([...event.target.files ?? []]); setDone(undefined); event.target.value = ""; }} /></label>
    {files.length > 0 && !now && (groups.size ? <div className="note">
      <p>找到 {groups.size} 只，{[...groups.values()].flat().length} 个文件，其中 {fresh} 只是新的。{loose > 0 && `另有 ${loose} 个文件不在子文件夹里、太大或格式不支持，会跳过。`}</p>
      {fresh > 0 && <><Choice label="新建的都是" choices={options.species} value={species} onChange={setSpecies} /><Choice label="毛型先设为" choices={options.coats} value={coat} onChange={setCoat} /></>}
      <button className="primary" onClick={() => void start()}>开始导入</button>
    </div> : <p className="note">没有找到子文件夹里的照片或视频，请检查文件夹的层级。</p>)}
    {now && <p className="note" role="status">{now.at + 1} / {groups.size}：{now.code}{now.sending && `，${now.sending.done + 1} / ${now.sending.total}`}<progress value={(now.at + (now.sending?.share ?? 0)) / groups.size} />上传完之前请不要关闭页面。</p>}
    {done && <ul className="note" role="status">{done.map(text => <li key={text}>{text}</li>)}</ul>}
  </section>;
}
