import { useEffect, useMemo, useRef, useState } from "react";
import type { BodyParams } from "../core/body";
import { COATS, type CoatType, type Dimension, type Source } from "../core/coat";
import { shapeFromPhoto, type Look } from "../core/look";
import { recommendFor, resolveMeasurements } from "../core/measure";
import { PRESETS, SAMPLE_PRODUCTS } from "../core/samples";
import { CSV_HEADER, evaluateSize, parseProductCsv, type Tightness } from "../core/sizing";
import { PhotoPanel, type PhotoLook } from "./PhotoPanel";
import { ScanPanel } from "./ScanPanel";
import { FIT_COLOURS, PetScene } from "./scene";
import { fromPreset, usePet, type PetState } from "./state";

const TABS = [["body", "体型"], ["photo", "拍照量"], ["fur", "毛发"], ["fit", "试穿"], ["scan", "建模"]] as const;
type Tab = (typeof TABS)[number][0];
const DIMENSIONS: Dimension[] = ["chest", "neck", "back"];
const NAMES: Record<Dimension, string> = { chest: "胸围", neck: "颈围", back: "背长" };
const SOURCES: Record<Source, string> = { example: "示例值", manual: "手动", photo: "照片", scan: "扫描", tape: "软尺" };
const FITS: Record<Tightness, string> = { ok: "合适", edge: "接近边界", tight: "偏紧", loose: "偏松" };
const SHAPE: { key: keyof BodyParams; label: string; min: number; max: number; step: number; unit: string; dimension?: Dimension }[] = [
  { key: "chestGirth", label: "胸围", min: 25, max: 110, step: 0.5, unit: "cm", dimension: "chest" },
  { key: "neckGirth", label: "颈围", min: 15, max: 75, step: 0.5, unit: "cm", dimension: "neck" },
  { key: "backLength", label: "背长", min: 18, max: 90, step: 0.5, unit: "cm", dimension: "back" },
  { key: "waistGirth", label: "腰围", min: 20, max: 95, step: 0.5, unit: "cm" },
  { key: "height", label: "肩高", min: 15, max: 90, step: 0.5, unit: "cm" },
  { key: "legGirth", label: "前腿根围", min: 6, max: 40, step: 0.5, unit: "cm" },
  { key: "chestRatio", label: "胸部宽窄", min: 0.55, max: 1.1, step: 0.01, unit: "" },
  { key: "neckAngle", label: "抬头角度", min: 5, max: 75, step: 1, unit: "°" },
];
const COLOURS = ["#e9dfcd", "#d3a055", "#c57f42", "#9a5f3c", "#5a3d2e", "#8b8b8d", "#2f2c2c"];

export function App() {
  const [pet, setPet] = usePet(), [tab, setTab] = useState<Tab>("body"), [scene, setScene] = useState<PetScene>(), [failed, setFailed] = useState(false), [scanned, setScanned] = useState(false), [showPet, setShowPet] = useState(true), [look, setLook] = useState<Look>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const change = (patch: Partial<PetState>) => setPet(now => ({ ...now, ...patch }));

  // 毛厚扣完不是正数时（标点错误），退回没有照片的结果并提示。
  const { result, problem } = useMemo(() => {
    try { return { result: resolveMeasurements(pet), problem: "" }; } catch (error) { return { result: resolveMeasurements({ ...pet, outer: {} }), problem: (error as Error).message }; }
  }, [pet]);
  const product = pet.products.find(item => item.id === pet.productId);
  const advice = useMemo(() => product && recommendFor(product, result), [product, result]);
  const fit = useMemo(() => {
    const chosen = product?.sizes.find(item => item.size === pet.size);
    return chosen ? evaluateSize(chosen, result.measurements) : advice?.best;
  }, [product, pet.size, result, advice]);

  useEffect(() => {
    let current: PetScene | undefined, gone = false;
    PetScene.create(canvas.current!).then(created => { if (gone) created.destroy(); else { current = created; setScene(created); } }, () => setFailed(true));
    return () => { gone = true; current?.destroy(); };
  }, []);
  useEffect(() => {
    scene?.update({ body: result.body, coat: pet.coat, loft: result.loft.value, colour: pet.colour, look, view: !scanned ? "body" : tab === "scan" ? "align" : showPet ? "pet" : "body", garment: !(scanned && tab === "scan") && product && fit ? { product, fit } : undefined });
  }, [scene, result, pet.coat, pet.colour, look, product, fit, scanned, tab, showPet]);

  const slide = (field: (typeof SHAPE)[number], value: number) => {
    const shape = { ...pet.shape, [field.key]: value };
    // 示例胸围改动时腰围等比跟随，避免出现胸小腰大的体型。
    if (field.key === "chestGirth") shape.waistGirth = pet.shape.waistGirth * (value / pet.shape.chestGirth);
    change({ shape, ...(field.dimension && { manual: { ...pet.manual, [field.dimension]: true } }) });
  };
  // 没有实测背长时，照片只提供比例，大小沿用现在的模型。
  const wear = ({ look: next, points, ground }: PhotoLook) => {
    const { neckBase: a, tailBase: b } = points;
    try { change({ shape: shapeFromPhoto(result.body, points, ground, result.body.backLength / Math.hypot(a.x - b.x, a.y - b.y), result.loft.value) }); setLook(next); } catch { /* 标点不成形时保持原样 */ }
  };
  const clear = (name: Dimension) => change({ tape: { ...pet.tape, [name]: undefined }, ...(name === "back" ? { back: undefined } : { outer: { ...pet.outer, [name]: undefined } }) });

  return <div className="app">
    <header><h1>量体试穿</h1><span>原型</span>
      <div className="views">{([["侧面", 90, 4], ["正面", 8, 6], ["俯视", 90, 85]] as const).map(([name, yaw, pitch]) => <button key={name} onClick={() => scene?.setView(yaw, pitch)}>{name}</button>)}</div>
    </header>
    <main>
      <div className="stage">
        <canvas ref={canvas} tabIndex={0} aria-label="狗的三维模型，拖动旋转，双指或滚轮缩放" />
        {failed && <p className="fallback">这台设备的浏览器不支持 3D 显示，尺寸和选码仍可使用。</p>}
        {scanned && tab !== "scan" && <div className="switch" role="group" aria-label="显示哪个模型"><button aria-pressed={showPet} onClick={() => setShowPet(true)}>我的宠物</button><button aria-pressed={!showPet} onClick={() => setShowPet(false)}>标准模型</button></div>}
      </div>
      <dl className="sizes">{DIMENSIONS.map(name => { const { value, sigma, source } = result.measurements[name]; return <div key={name} data-source={source}><dt>{NAMES[name]}</dt><dd><b>{value.toFixed(1)}</b> {source !== "example" && `±${(2 * sigma).toFixed(1)} `}cm</dd><dd>{SOURCES[source]}</dd></div>; })}</dl>
    </main>
    <aside>
      <nav role="tablist" aria-label="功能">{TABS.map(([id, label]) => <button key={id} id={`tab-${id}`} role="tab" aria-selected={tab === id} aria-controls="panel" onClick={() => setTab(id)}>{label}</button>)}</nav>
      <div className="panel" id="panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {problem && <p role="alert" className="note">{problem}</p>}
        {tab === "body" && <section>
          <p>选一个接近的体型，再拖动调整。这些是示例体型，不是品种标准。</p>
          <div className="chips">{PRESETS.map(item => <button key={item.id} aria-pressed={pet.preset === item.id} onClick={() => { setLook(undefined); const fresh = fromPreset(item.id); change({ preset: fresh.preset, shape: fresh.shape, coat: fresh.coat, colour: fresh.colour, manual: {}, tape: {}, outer: {}, back: undefined, size: undefined }); }}>{item.name}</button>)}</div>
          {SHAPE.map(field => {
            const measured = field.dimension && !["example", "manual"].includes(result.measurements[field.dimension].source), value = result.body[field.key];
            return <div className="slider" key={field.key}><label htmlFor={`shape-${field.key}`}>{field.label}</label>
              {measured ? <button className="plain" onClick={() => clear(field.dimension!)}>清除{SOURCES[result.measurements[field.dimension!].source]}结果，改为手动</button>
                : <input id={`shape-${field.key}`} type="range" min={field.min} max={field.max} step={field.step} value={pet.shape[field.key]} onChange={event => slide(field, Number(event.target.value))} />}
              <output>{value.toFixed(field.step < 0.1 ? 2 : field.step < 1 ? 1 : 0)}{field.unit}</output></div>;
          })}
          <div className="swatches" role="group" aria-label="毛色">{COLOURS.map(colour => <button key={colour} aria-label={`毛色 ${colour}`} aria-pressed={!look && pet.colour === colour} style={{ background: colour }} onClick={() => { setLook(undefined); change({ colour }); }} />)}</div>
          {look && <p className="note">现在用的是照片里的毛色，左右两侧相同。它只供观看，不参与量尺寸。点一个纯色可以换掉。</p>}
        </section>}
        {/* 标点保留在页面里，切换标签不会丢。 */}
        <div hidden={tab !== "photo"}><PhotoPanel chestRatio={pet.shape.chestRatio} onResult={({ back, chest, neck }) => change({ back, outer: { chest, neck } })} onLook={wear} /></div>
        {tab === "fur" && <section>
          <div className="chips">{(Object.keys(COATS) as CoatType[]).map(id => <button key={id} aria-pressed={pet.coat === id} onClick={() => change({ coat: id })}>{COATS[id].label}</button>)}</div>
          <p>相机看到的是蓬松的外表面，商品贴着的是压实后的毛。{result.loft.calibrated ? "已用软尺校准" : "按毛发类型估计"}，这层蓬松厚度约 <b>{result.loft.value.toFixed(1)} cm</b>，误差约 ±{(2 * result.loft.sigma).toFixed(1)} cm。</p>
          {result.needsTape && <p className="note">这种毛只看照片误差太大。请量一次胸围，用来校准。</p>}
          <h2>软尺实测</h2>
          <p>贴身量，不勒紧。有软尺结果时优先采用。</p>
          <div className="fields">{DIMENSIONS.map(name => <TapeField key={name} name={name} value={pet.tape[name]} onChange={value => change({ tape: { ...pet.tape, [name]: value } })} />)}</div>
        </section>}
        {tab === "fit" && <FitTab {...{ pet, change, advice, fit, product, needsTape: result.needsTape, measurements: result.measurements }} />}
        <div hidden={tab !== "scan"}><ScanPanel scene={scene} body={result.body} realBack={["tape", "photo"].includes(result.measurements.back.source)} loaded={scanned} onLoaded={setScanned} onGirths={outer => change({ outer: { ...pet.outer, ...outer } })} /></div>
      </div>
    </aside>
  </div>;
}

function TapeField({ name, value, onChange }: { name: Dimension; value?: number; onChange: (value?: number) => void }) {
  const [text, setText] = useState(value?.toString() ?? "");
  const number = Number(text), valid = number >= 10 && number <= 150;
  return <label>{NAMES[name]}<span><input id={`tape-${name}`} inputMode="decimal" value={text} aria-invalid={text !== "" && !valid} onChange={event => {
    setText(event.target.value);
    const next = Number(event.target.value);
    onChange(event.target.value.trim() && next >= 10 && next <= 150 ? next : undefined);
  }} />cm</span>{text !== "" && !valid && <small>请填 10 到 150</small>}</label>;
}

interface FitProps { pet: PetState; change: (patch: Partial<PetState>) => void; advice?: ReturnType<typeof recommendFor>; fit?: ReturnType<typeof evaluateSize>; product?: PetState["products"][number]; needsTape: boolean; measurements: ReturnType<typeof resolveMeasurements>["measurements"] }

function FitTab({ pet, change, advice, fit, product, needsTape, measurements }: FitProps) {
  const [message, setMessage] = useState("");
  const load = async (file?: File) => {
    if (!file) return;
    try {
      const products = parseProductCsv(await file.text());
      change({ products, sampleProducts: false, productId: products[0].id, size: undefined });
      setMessage(`已导入 ${products.length} 个商品。`);
    } catch (error) { setMessage(`没有导入：${(error as Error).message}`); }
  };
  const weakest = advice && NAMES[advice.best.weakest];
  return <section>
    {pet.sampleProducts && <p className="note">下面是示例商品和示例尺码，不是真实商品数据。</p>}
    <div className="chips">{pet.products.map(item => <button key={item.id} aria-pressed={item.id === pet.productId} onClick={() => change({ productId: item.id, size: undefined })}>{item.name}</button>)}<button aria-pressed={!product} onClick={() => change({ productId: undefined, size: undefined })}>不穿</button></div>
    {product && advice && fit && <>
      <div className="advice" data-status={advice.status}>
        {advice.status === "none" ? <><h2>没有合适的尺码</h2><p>最接近的是 {advice.best.size.size}，问题在{(Object.entries(advice.best.tightness) as [Dimension, Tightness][]).filter(([, state]) => state === "tight" || state === "loose").map(([name, state]) => `${NAMES[name]}${FITS[state]}`).join("、")}。</p></>
          : <><h2>推荐 {advice.best.size.size}</h2><p>{advice.example ? "现在用的是示例体型。先量自己的狗，再看推荐。" : needsTape ? "长毛或卷毛还没有用软尺校准，请先量一次胸围。" : advice.status === "confident" ? "各项尺寸都在范围内，考虑误差后仍有把握。" : `还不够确定，请用软尺复核${weakest}。`}</p></>}
      </div>
      <div className="chips" role="group" aria-label="试穿尺码">{product.sizes.map(({ size }) => <button key={size} aria-pressed={size === fit.size.size} onClick={() => change({ size })}>{size}</button>)}</div>
      <ul className="checks">{(Object.entries(fit.size.ranges) as [Dimension, [number, number]][]).map(([name, [min, max]]) => {
        const state = fit.tightness[name]!, value = measurements[name].value, low = min - (max - min) * 0.5, at = Math.min(100, Math.max(0, ((value - low) / ((max - min) * 2)) * 100));
        return <li key={name}><span>{NAMES[name]}</span><div className="gauge"><i style={{ left: `${at}%`, background: FIT_COLOURS[state] }} /></div><b style={{ borderColor: FIT_COLOURS[state] }}>{FITS[state]}</b><small>你的 {value.toFixed(1)}，适合 {min}–{max} cm</small></li>;
      })}</ul>
      <p>3D 里商品的颜色和这里一致。版型是简化示意，不代表真实剪裁。</p>
    </>}
    <details><summary>导入自己的尺码表</summary><p>CSV 文件，围度填适合的身体尺寸（厘米）。类型填 harness（胸背）、coat（衣服）或 collar（项圈），不限制的项目留空。第一行表头：</p><code>{CSV_HEADER}</code>
      <label className="file">选择 CSV<input id="product-csv" type="file" accept=".csv,text/csv" onChange={event => { void load(event.target.files?.[0]); event.target.value = ""; }} /></label>
      {!pet.sampleProducts && <button className="plain" onClick={() => change({ products: SAMPLE_PRODUCTS, sampleProducts: true, productId: SAMPLE_PRODUCTS[0].id, size: undefined })}>恢复示例商品</button>}
    </details>
    {message && <p role="status" className="note">{message}</p>}
  </section>;
}
