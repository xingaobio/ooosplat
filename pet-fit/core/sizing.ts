import type { Dimension, Estimate } from "./coat";

export type ProductType = "harness" | "coat" | "collar";
export type Range = [min: number, max: number];
export interface ProductSize { size: string; ranges: Partial<Record<Dimension, Range>>; strapWidth: number }
export interface Product { id: string; name: string; type: ProductType; sizes: ProductSize[] }
export type Measurements = Record<Dimension, Estimate>;
export type Tightness = "ok" | "edge" | "tight" | "loose";

function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail = 0.3989422804 * Math.exp((-z * z) / 2) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - tail : tail;
}

export function rangeProbability({ value, sigma }: Estimate, [min, max]: Range): number {
  return Math.max(0, normalCdf((max - value) / sigma) - normalCdf((min - value) / sigma));
}

export function tightness(value: number, [min, max]: Range): Tightness {
  if (value > max) return "tight";
  if (value < min) return "loose";
  const margin = Math.min((max - min) * 0.15, value * 0.03);
  return value > max - margin || value < min + margin ? "edge" : "ok";
}

export interface SizeFit { size: ProductSize; probability: number; tightness: Partial<Record<Dimension, Tightness>>; weakest: Dimension }
export interface Recommendation {
  status: "confident" | "check" | "none";
  best: SizeFit;
  all: SizeFit[];
}

export function evaluateSize(size: ProductSize, body: Measurements): SizeFit {
  let probability = 1, weakest: Dimension | undefined, lowest = Infinity;
  const states: Partial<Record<Dimension, Tightness>> = {};
  for (const [name, range] of Object.entries(size.ranges) as [Dimension, Range][]) {
    const p = rangeProbability(body[name], range);
    // 各尺寸误差按独立处理；长毛等共同误差会让真实概率略有偏差。
    probability *= p;
    states[name] = tightness(body[name].value, range);
    if (p < lowest) { lowest = p; weakest = name; }
  }
  if (!weakest) throw new Error(`尺码 ${size.size} 没有任何尺寸范围`);
  return { size, probability, tightness: states, weakest };
}

export function recommend(product: Product, body: Measurements): Recommendation {
  if (!product.sizes.length) throw new Error(`${product.name} 没有尺码`);
  const all = product.sizes.map(size => evaluateSize(size, body));
  const inside = (fit: SizeFit) => Object.values(fit.tightness).every(state => state === "ok" || state === "edge");
  const best = all.reduce((a, b) => Number(inside(b)) - Number(inside(a)) > 0 || (inside(a) === inside(b) && b.probability > a.probability) ? b : a);
  return { all, best, status: !inside(best) ? "none" : best.probability >= 0.8 ? "confident" : "check" };
}

const TYPES: ProductType[] = ["harness", "coat", "collar"];
export const CSV_HEADER = "product_id,name,type,size,chest_min,chest_max,neck_min,neck_max,back_min,back_max,strap_width";

/** 商品尺码表。围度填“适合的身体尺寸”，留空表示该商品不看这一项。 */
export function parseProductCsv(text: string): Product[] {
  const rows = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((line, i) => ({ line, number: i + 1 })).filter(row => row.line.trim());
  if (!rows.length) throw new Error("文件是空的");
  const header = splitCsv(rows[0].line).map(cell => cell.trim().toLowerCase());
  const missing = CSV_HEADER.split(",").filter(name => name !== "strap_width" && !header.includes(name));
  if (missing.length) throw new Error(`缺少列：${missing.join("、")}`);
  const products = new Map<string, Product>();
  for (const { line, number } of rows.slice(1)) {
    const cells = splitCsv(line), get = (name: string) => (cells[header.indexOf(name)] ?? "").trim();
    const id = get("product_id"), type = get("type") as ProductType, size = get("size");
    if (!id || !size) throw new Error(`第 ${number} 行缺少商品编号或尺码`);
    if (!TYPES.includes(type)) throw new Error(`第 ${number} 行的类型应为 harness、coat 或 collar`);
    const ranges: ProductSize["ranges"] = {};
    for (const name of ["chest", "neck", "back"] as Dimension[]) {
      const min = get(`${name}_min`), max = get(`${name}_max`);
      if (!min && !max) continue;
      const range: Range = [Number(min), Number(max)];
      if (!min || !max || !range.every(Number.isFinite) || range[0] <= 0 || range[0] >= range[1]) throw new Error(`第 ${number} 行的 ${name} 范围无效`);
      ranges[name] = range;
    }
    if (!Object.keys(ranges).length) throw new Error(`第 ${number} 行没有任何尺寸范围`);
    const strapWidth = Number(get("strap_width") || 2.5);
    if (!(strapWidth > 0)) throw new Error(`第 ${number} 行的织带宽度无效`);
    const product = products.get(id) ?? { id, name: get("name") || id, type, sizes: [] };
    if (product.type !== type) throw new Error(`第 ${number} 行：同一商品的类型不一致`);
    if (product.sizes.some(item => item.size === size)) throw new Error(`第 ${number} 行：尺码 ${size} 重复`);
    product.sizes.push({ size, ranges, strapWidth });
    products.set(id, product);
  }
  if (!products.size) throw new Error("没有商品数据");
  return [...products.values()];
}

function splitCsv(line: string): string[] {
  const cells: string[] = [];
  let cell = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { cells.push(cell); cell = ""; } else cell += ch;
  }
  cells.push(cell);
  return cells;
}
