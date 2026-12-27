import { useState } from "react";
import { ACCEPT, accepted, call, uploadAll, type Options, type Pet, type PetSummary, type Sending } from "./api";

/** 一只的素材。没有名字时平台按日期编号。 */
interface Group { code?: string; files: File[] }
interface Found { groups: Group[]; skipped: number }

const visible = (name: string) => !name.startsWith(".");

/** 路径 → 每只一组。选中的文件夹里有子文件夹时，一个子文件夹是一只；没有子文件夹时，这个文件夹就是一只。 */
export function group(items: { path: string; file: File }[], largest: number): Found {
  const good = items.filter(({ file }) => accepted(file.name) && file.size <= largest), parts = good.map(({ path }) => path.split("/"));
  let skipped = items.filter(({ file }) => visible(file.name)).length - good.length;
  const roots = new Set(parts.map(([root]) => root)), loose = good.filter((_, i) => parts[i].length === 1).map(({ file }) => file);
  // 只拖进来一个文件夹时，它多半是装着很多只的大文件夹。
  const depth = !loose.length && roots.size === 1 && parts.some(part => part.length > 2) ? 1 : 0, groups = new Map<string, File[]>();
  good.forEach(({ file }, i) => {
    if (parts[i].length === 1) return;
    if (parts[i].length < depth + 2) { skipped++; return; }
    groups.set(parts[i][depth], [...groups.get(parts[i][depth]) ?? [], file]);
  });
  return { groups: [...loose.length ? [{ files: loose }] : [], ...[...groups].map(([code, files]) => ({ code, files }))], skipped };
}

async function read(entry: FileSystemEntry): Promise<{ path: string; file: File }[]> {
  if (entry.isFile) return [{ path: entry.fullPath.slice(1), file: await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject)) }];
  const reader = (entry as FileSystemDirectoryEntry).createReader(), inside: FileSystemEntry[] = [];
  // 每次最多给 100 个，要读到空为止。
  for (;;) { const some = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject)); if (!some.length) break; inside.push(...some); }
  return (await Promise.all(inside.map(read))).flat();
}

/** 拖进来就开始：建档、上传，其余由平台自动完成。 */
export function Intake({ options, pets, onChanged }: { options: Options; pets: PetSummary[]; onChanged: () => void }) {
  const [found, setFound] = useState<Found>(), [now, setNow] = useState<{ at: number; total: number; code: string; sending?: Sending }>(), [done, setDone] = useState<string[]>(), [over, setOver] = useState(false);
  const known = new Map(pets.map(pet => [pet.code.toLowerCase(), pet.id])), old = (item: Group) => item.code ? known.get(item.code.toLowerCase()) : undefined;
  const start = async ({ groups }: Found) => {
    const problems: string[] = [];
    let sent = 0, last = "";
    setFound(undefined); setDone(undefined);
    for (const [at, item] of groups.entries()) {
      setNow({ at, total: groups.length, code: item.code ?? "" });
      try {
        const id = old(item), pet = id ? await call<Pet>(`pets/${id}`) : await call<Pet>("pets", "POST", item.code ? { code: item.code } : {});
        onChanged();
        const bad = await uploadAll(pet.records[0].id, item.files, sending => setNow({ at, total: groups.length, code: pet.code, sending }));
        sent += item.files.length - bad.length; last = pet.id; problems.push(...bad.map(text => `${pet.code}：${text}`));
      } catch (error) { problems.push(`${item.code ?? "新的一只"}：${(error as Error).message}`); }
    }
    setNow(undefined); onChanged();
    if (groups.length === 1 && last && !problems.length) { location.hash = `pets/${last}`; return; }
    setDone([`已上传 ${sent} 个文件，正在后台处理。可以关掉页面，处理不会停。`, ...problems]);
  };
  const take = (items: { path: string; file: File }[]) => {
    const next = group(items, options.maxFileBytes);
    if (!next.groups.length) setDone(["没有找到能用的照片或视频。"]);
    else if (next.groups.length === 1 && !old(next.groups[0]) && !next.skipped) void start(next);
    else { setDone(undefined); setFound(next); }
  };
  const drop = async (data: DataTransfer) => {
    const entries = [...data.items].map(item => item.webkitGetAsEntry()).filter(entry => entry !== null);
    try { take((await Promise.all(entries.map(read))).flat()); } catch { setDone(["读不了这些文件，请重试。"]); }
  };
  return <article className="intake"><h2>加入新的猫狗</h2>
    {now ? <div className="note" role="status"><p>{now.total > 1 && `第 ${now.at + 1} / ${now.total} 只，`}{now.code}{now.sending && `，第 ${now.sending.done + 1} / ${now.sending.total} 个文件`}</p><progress value={(now.at + (now.sending?.share ?? 0)) / now.total} /><p>传完之前请不要关闭页面。</p></div> : <>
      <div className="drop big" data-over={over} onDragOver={event => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={event => { event.preventDefault(); setOver(false); void drop(event.dataTransfer); }}>
        <b>把照片、视频或文件夹拖到这里</b>
        <small>一只就直接拖照片和视频。很多只就每只放一个文件夹，用名字命名，一起拖进来。</small>
        <div className="row"><label className="button primary">选照片和视频<input type="file" multiple accept={ACCEPT} onChange={event => { take([...event.target.files ?? []].map(file => ({ path: file.name, file }))); event.target.value = ""; }} /></label>
          <label className="button">选文件夹<input type="file" ref={input => input?.setAttribute("webkitdirectory", "")} onChange={event => { take([...event.target.files ?? []].map(file => ({ path: file.webkitRelativePath, file }))); event.target.value = ""; }} /></label></div>
      </div>
      {found && <div className="note"><p>找到 {found.groups.length} 只，{found.groups.flatMap(item => item.files).length} 个文件：{found.groups.slice(0, 6).map(item => item.code ?? "没有名字的一只").join("、")}{found.groups.length > 6 && " 等"}。{found.groups.some(old) && `其中 ${found.groups.filter(old).length} 只已有档案，会加进去。`}{found.skipped > 0 && `另有 ${found.skipped} 个文件位置不对、太大或格式不支持，会跳过。`}</p>
        <div className="row"><button className="primary" onClick={() => void start(found)}>开始</button><button onClick={() => setFound(undefined)}>取消</button></div></div>}
    </>}
    {done && <ul className="note" role="status">{done.map(text => <li key={text}>{text}</li>)}</ul>}
    <section className="card"><h3>之后会自动完成</h3>
      <ol><li>{options.recognises ? "判断是猫还是狗、什么品种和毛型。没有把握时会请你选。" : "识别品种的模型还没有下载，物种和毛型先由你选。"}</li><li>抠图、标点、算身体比例，视频还会重建 3D 模型。</li><li>扣掉毛厚，算出尺寸，推荐胸背和衣服尺码。</li></ol></section>
    <section className="card"><h3>每只最好拍两张</h3>
      <ul className="dots"><li><b>正侧面</b>：站直，四条腿都看得见，镜头和身体一样高。</li><li><b>从背上往下</b>：站在它身边，手机举高、放平，正对背部，头和尾巴都拍进去。文件名里带“俯拍”就一定按俯拍处理，不带会自动判断。用来量胸宽，法斗、巴哥这类胸宽的尤其需要。</li></ul></section>
    <section className="card"><h3>照片看不出真实大小，还需要下面任意一样</h3>
      <ul className="dots"><li><b>体重</b>（只限狗）：最省事。能推出胸围，误差约 6%。太胖、太瘦或不到九个月的会差一些。</li><li><b>比例标记</b>：<a href="api/ruler.pdf" target="_blank" rel="noreferrer">打印这张纸</a>，剪下来贴在硬纸板上，拍照时放在身体旁边、正对镜头。打印时选“实际大小”，纸上的线应该正好 10 厘米。之后什么都不用填。</li><li><b>软尺胸围</b>：选码最准，尤其是长毛的。</li><li><b>软尺背长</b>：颈根到尾根。</li></ul></section>
  </article>;
}
