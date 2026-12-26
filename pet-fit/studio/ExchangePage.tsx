import { useState } from "react";
import { call, type Options } from "./api";

export function ExchangePage({ options, onChanged }: { options: Options; onChanged: () => void }) {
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
      <p>下载模板，用 Excel 或 Numbers 填好，存成 CSV 再导入。编号相同的会更新，空格子不会清掉已有内容。物种和毛型不填的话，有了照片会自动判断。有一行填错，整份都不会导入。</p>
      <div className="row"><a className="button" href="api/template.csv">下载模板</a><label className="button primary">选择 CSV<input type="file" accept=".csv,text/csv" onChange={event => { void table(event.target.files?.[0]); event.target.value = ""; }} /></label></div>
      {message && <p role="status" className={message.bad ? "note bad" : "note"}>{message.text}</p>}
    </section>
    <section className="card"><h3>导入照片和视频</h3><p>每只放一个文件夹，用编号或名字命名，在<a href="#pets/new">加入新的猫狗</a>里一起拖进去。和表格里的编号一致时会自动对上。</p></section>
    <section className="card"><h3>导出</h3>
      <p>表格可以改完再导回来。数据集包含去掉定位信息的图片、抠图、标点、3D 模型和全部尺寸，用来以后训练自己的模型，不含原始照片和视频。</p>
      <div className="row"><a className="button" href="api/export.csv">导出表格</a><a className="button" href="api/export.zip">导出数据集</a></div>
    </section>
    <section className="card"><h3>备份</h3><p>所有内容都在这台电脑的一个文件夹里。先关掉平台，再把整个文件夹拷走，就是完整备份：</p><code>{options.data}</code></section>
  </article>;
}
