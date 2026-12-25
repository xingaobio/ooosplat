"""把处理结果换算成厘米，并汇总成每条记录的估算值。"""
from __future__ import annotations

import json
import math
import shutil
import statistics
import subprocess
from pathlib import Path
from typing import Any

from .calibrate import Fit
from .names import CARD_CM, DIMENSIONS


class Measurer:
    """调用打包好的测量代码（pet-fit/core/cli.ts），和试穿网页用的是同一套。"""

    def __init__(self, script: Path):
        self.script = script

    def missing(self) -> list[str]:
        return ([] if shutil.which("node") else ["Node"]) + ([] if self.script.exists() else ["测量脚本（npm run build:pet-studio）"])

    def ask(self, **request: Any) -> Any:
        done = subprocess.run(["node", str(self.script)], input=json.dumps(request), capture_output=True, text=True, timeout=600)
        if done.returncode:
            raise RuntimeError(done.stderr[-2000:])
        return json.loads(done.stdout)


def mean(values: list[float] | None) -> float | None:
    return statistics.fmean(values) if values else None


def scale_of(raw: dict[str, float], tape: dict[str, list[float]], card: float | None) -> tuple[float, str] | None:
    """每单位多少厘米，以及依据。软尺最可靠，其次是照片里的卡片。"""
    for name in ("back", "height"):
        value = mean(tape.get(name))
        if value and raw.get(name, 0) > 0:
            return value / raw[name], name
    return (CARD_CM / card, "card") if card and card > 0 else None


def outer_sizes(runs: list[dict], tape: dict[str, list[float]], checked: bool = False) -> tuple[dict[str, dict[str, float]], dict[str, str]]:
    """每种方法、每个部位的外轮廓厘米数，还没有修正。多张照片取中位数。

    用来定尺度的那个部位等于软尺值本身，不能算作估算，所以去掉。
    有人工确认过标点的照片时只用这些。checked 表示没确认过的一律不用，修正模型用它，避免学到错的标点。
    """
    sure = [run for run in runs if run["kind"] == "side" and run["result"].get("checked")]
    scans = [run for run in runs if run["kind"] == "scan" and (not checked or run["result"].get("method") == "landmarks")]
    runs = scans + (sure if sure or checked else [run for run in runs if run["kind"] == "side"])
    values: dict[str, dict[str, list[float]]] = {}
    by: dict[str, str] = {}
    for run in runs:
        result = run["result"]
        raw = result.get("raw")
        if run["state"] != "done" or not raw:
            continue
        found = scale_of(raw, tape, result.get("card"))
        if not found:
            continue
        scale, source = found
        method = "scan" if run["kind"] == "scan" else "photo"
        by[method] = source
        for name, value in raw.items():
            if name != source and value and math.isfinite(value):
                values.setdefault(method, {}).setdefault(name, []).append(value * scale)
    return {method: {name: statistics.median(v) for name, v in dims.items()} for method, dims in values.items()}, by


def estimates(runs: list[dict], tape: dict[str, list[float]], species: str, coat: str, fit: Fit) -> dict[str, Any]:
    outer, by = outer_sizes(runs, tape)
    out: dict[str, dict[str, Any]] = {}
    for method, dims in outer.items():
        for name, value in dims.items():
            predicted, sigma = fit.predict(species, method, name, coat, value)
            entry = {"method": method, "outer": round(value, 2), "value": round(predicted, 2), "sigma": round(sigma, 2)}
            out.setdefault(name, {})[method] = entry
    best = {name: min(found.values(), key=lambda e: e["sigma"]) for name, found in out.items()}
    return {"methods": out, "best": best, "scale": by, "checked": any(run["result"].get("checked") for run in runs)}


def warnings(tape: dict[str, list[float]], estimate: dict[str, Any]) -> list[str]:
    """可能录错的地方。只提醒，不改数据。"""
    out = []
    for name, values in tape.items():
        label = DIMENSIONS[name].label
        if len(values) > 1 and max(values) - min(values) > max(1.0, 0.05 * statistics.fmean(values)):
            out.append(f"{label}几次量的结果相差较大，请再量一次。")
        best = estimate["best"].get(name)
        if best and abs(best["value"] - statistics.fmean(values)) > max(3 * best["sigma"], 0.2 * statistics.fmean(values)):
            out.append(f"{label}软尺是 {statistics.fmean(values):.1f}，估算是 {best['value']:.1f}，相差很多。请检查是否填错，或照片标点是否准确。")
    chest, neck, waist = (mean(tape.get(name)) for name in ("chest", "neck", "waist"))
    if chest and neck and neck >= chest:
        out.append("颈围不应大于胸围，请检查是否填反。")
    if chest and waist and waist > chest * 1.25:
        out.append("腰围比胸围大很多，请检查是否填错。")
    return out
