/** 给 Python 服务调用：标准输入一段 JSON，标准输出一段 JSON。这样网页和服务用同一套测量代码。 */
import { readFileSync } from "node:fs";
import { analyseSide, measureScan, measureSide } from "./analyse";
import type { Point } from "./photo";
import type { BodyPoint } from "./silhouette";
import { TEMPLATES, type Species } from "./species";

type Request = { species: Species } & (
  | { kind: "side"; masks: { path: string; width: number; height: number }[] }
  | { kind: "points"; points: Record<BodyPoint, Point>; ground: number; belly?: Point }
  | { kind: "scan"; path: string });

function answer(request: Request): unknown {
  const shape = TEMPLATES[request.species];
  if (request.kind === "side") return request.masks.map(({ path, width, height }) => analyseSide({ width, height, data: new Uint8Array(readFileSync(path)) }, request.species) ?? null);
  if (request.kind === "points") return measureSide(request.points, request.ground, request.belly, shape);
  const bytes = readFileSync(request.path);
  return measureScan(new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), shape);
}

process.stdout.write(JSON.stringify(answer(JSON.parse(readFileSync(0, "utf8")) as Request)));
