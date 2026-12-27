import type { CoatType } from "../core/coat";
import type { Raw } from "../core/analyse";
import type { Point } from "../core/photo";
import type { BodyPoint, Landmarks } from "../core/silhouette";
import type { Species } from "../core/species";

export type Method = "photo" | "scan" | "weight";
export interface Dimension { name: string; label: string; low: number; high: number; estimated: boolean; hint: string }
export interface Options { dimensions: Dimension[]; species: Record<Species, string>; sexes: Record<string, string>; coats: Record<CoatType, string>; methods: Record<Method, string>; maxFileBytes: number; missing: Record<"side" | "scan", string[]>; data: string; furs: Record<string, string>; breeds: { name: string; species: Species; coat: CoatType }[]; recognises: boolean }
export interface PetFields { code: string; species: Species; breed: string; sex: string; birth: string; coat: CoatType; notes: string }
/** 自动判断的结果，后面的数是概率。 */
export interface Guess { species: [Species, number]; coat: [CoatType, number]; breeds: [string, number][] }
export type AutoField = "species" | "breed" | "coat";
/** auto 是还没有人改过的字段；unsure 是其中没认准的。 */
interface Known { guess: Guess | Record<string, never>; auto: AutoField[]; unsure?: AutoField[] }
export interface SizeAdvice { kind: "harness" | "clothes"; product: string; size: string | null; range: [string | null, string | null] | null; notes: string[] }
export interface PetSummary extends PetFields, Known { sizes: SizeAdvice[]; id: string; updated: number; photos: number; videos: number; cover: string | null; taped: number; busy: boolean; waiting: boolean; failed: boolean; measured: boolean; unchecked: boolean }
export type Marks = Record<string, Point>;
export interface RunResult { width?: number; height?: number; note?: string; auto?: Landmarks; raw?: Raw; checked?: boolean; /** 从背上往下拍的照片，只量胸宽 */ view?: "top"; top?: Marks; /** 胸宽 ÷ 背长 */ share?: number; model?: string; rotation?: [number, number, number, number]; coverage?: number }
export interface Run { id: string; media: string | null; kind: "side" | "scan"; state: "queued" | "running" | "done" | "failed"; stage: string; progress: number; error: string; result: RunResult }
export interface Media { id: string; kind: "photo" | "video"; name: string; bytes: number; points: { points: Marks } | null; view: "" | "side" | "top" }
export interface Estimate { method: Method; /** 外轮廓。体重推的没有 */ outer: number | null; value: number; sigma: number }
export interface PetRecord { id: string; date: string; weight: number | null; notes: string; fur: string; sizes: SizeAdvice[]; include: boolean; measurements: Record<string, number[]>; media: Media[]; runs: Run[]; warnings: string[]; estimates: { methods: Record<string, Partial<Record<Method, Estimate>>>; best: Record<string, Estimate>; scale: Partial<Record<Method, "back" | "height" | "chest" | "card" | "ruler" | "weight" | "photo">>; /** 胸宽的依据，ratio 是胸宽 ÷ 胸深 */ width: { from: "top" | "breed" | "species"; ratio: number }; checked: boolean } }
export interface Pet extends PetFields, Known { id: string; ownCharts: boolean; records: PetRecord[] }
interface Errors { mae: number; bias: number }
export interface Calibration {
  pets: number; count: number; enough: boolean; allowed: boolean; least: number; recommended: number; newPets: number; active: number | null; auto: boolean;
  percent: Record<"plain" | "retrained" | "fresh", number | null>;
  table: { species: Species; method: Method; name: string; pets: number; count: number; plain: Errors; retrained: Errors; fresh: Errors | null }[];
  samples: { pet: string; code: string; species: Species; method: Method; name: string; tape: number; plain: number; retrained: number }[];
  parameters: { kind: "k" | "loft"; species: Species; what: string[]; value: number; sigma: number; start: number }[];
  versions: { id: number; active: boolean; created: number; pets: number; count: number; percent: Record<"plain" | "retrained", number> }[];
}

export interface Reference { id: string; kind: string; species: Species; breed: string; name: string; pose: string; maker: string; page: string; image: string; note: string; saved: boolean; sizes: Record<string, number>; points: Record<BodyPoint | "belly", Point> & { ground: number } | null }
export interface References { kinds: Record<string, string>; sizes: Record<string, string>; items: Reference[] }

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const failed = (text: string, status: number) => {
  try { const { detail } = JSON.parse(text) as { detail?: unknown }; if (typeof detail === "string") return new ApiError(detail, status); } catch { /* 不是 JSON */ }
  return new ApiError(status ? `平台出错了（${status}）` : "连不上平台，请确认它还在运行", status);
};

export async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let response: Response;
  const raw = body instanceof Blob;
  try { response = await fetch(`api/${path}`, { method, headers: { "x-petfit": "1", ...(body !== undefined && !raw && { "content-type": "application/json" }) }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) }); } catch { throw failed("", 0); }
  const text = await response.text();
  if (!response.ok) throw failed(text, response.status);
  return (text ? JSON.parse(text) : undefined) as T;
}

export const fileUrl = (id: string, name: string, version: string | number = "") => `api/files/${id}/${name}${version === "" ? "" : `?v=${version}`}`;

/** fetch 没有上传进度，所以用 XHR。 */
export function upload(record: string, file: File, onBytes: (loaded: number) => void, view = ""): Promise<{ id: string; duplicate: boolean }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `api/records/${record}/media?name=${encodeURIComponent(file.name)}&view=${view}`);
    xhr.setRequestHeader("x-petfit", "1");
    xhr.upload.onprogress = event => onBytes(event.loaded);
    xhr.onload = () => xhr.status < 300 ? resolve(JSON.parse(xhr.responseText)) : reject(failed(xhr.responseText, xhr.status));
    xhr.onerror = () => reject(failed("", 0));
    xhr.send(file);
  });
}

const VIDEO = /\.(mp4|mov|m4v|webm)$/i;
export const PHOTOS = ".jpg,.jpeg,.png,.webp,.heic,.heif";
export const ACCEPT = `${PHOTOS},.mp4,.mov,.m4v,.webm`;
export const accepted = (name: string) => ACCEPT.split(",").some(end => name.toLowerCase().endsWith(end));

export interface Sending { done: number; total: number; share: number; name: string }

/** 逐个上传。一个失败不影响其他的，最后一起说明。 */
export async function uploadAll(record: string, files: File[], onChange: (sending: Sending) => void, view = ""): Promise<string[]> {
  const total = files.reduce((sum, file) => sum + file.size, 0) || 1, problems: string[] = [];
  let sent = 0;
  for (const [done, file] of files.entries()) {
    onChange({ done, total: files.length, share: sent / total, name: file.name });
    try {
      const { duplicate } = await upload(record, file, loaded => onChange({ done, total: files.length, share: (sent + loaded) / total, name: file.name }), view);
      if (duplicate) problems.push(`${file.name}：已经传过，没有重复保存。`);
    } catch (error) { problems.push(`${file.name}：${(error as Error).message}`); }
    sent += file.size;
  }
  // 照片够多时顺便做 3D 重建。不够或已经在做，服务会拒绝，不用管。
  if (files.some(file => !VIDEO.test(file.name))) await call(`records/${record}/reconstruct?once=1`, "POST").catch(() => undefined);
  return problems;
}

/** "54, 54.5" → [54, 54.5]。空的返回空数组，看不懂的返回空值。 */
export function parseNumbers(text: string): number[] | undefined {
  const parts = text.trim().split(/[\s,，、/;；]+/).filter(Boolean), values = parts.map(Number);
  return values.every(Number.isFinite) ? values : undefined;
}

export const average = (values?: number[]) => values?.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined;
