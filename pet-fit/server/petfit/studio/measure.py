"""把处理结果换算成厘米，并汇总成每条记录的估算值。"""
from __future__ import annotations

import json
import math
import shutil
import statistics
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .calibrate import Fit
from .breeds import Breed
from .names import CARD_CM, CHEST_RATIO, DIMENSIONS
from .ruler import SIDE_CM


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


# 标记或卡片离身体远近不同会让比例偏一点；靠胸围换算时还带着照片宽度的误差，胸围是体重推的就再加上推算的误差。
SCALE_SIGMA = {"ruler": 0.04, "card": 0.05, "chest": 0.05, "weight": 0.08, "photo": 0.06}


# 胸宽从哪里来，以及它给胸围和腰围带来的相对误差。初始经验值。
WIDTH_SIGMA = {"top": 0.04, "breed": 0.05, "species": 0.06}
# 俯拍照算出的胸宽 ÷ 胸深超出这个范围，多半是标错了，不采用。
RATIO_RANGE = (0.5, 1.4)


def around(ratio: float) -> float:
    """半深为 1、宽深比为 ratio 的椭圆周长，同 core/body.ts。"""
    h = ((1 - ratio) / (1 + ratio)) ** 2
    return math.pi * (1 + ratio) * (1 + 3 * h / (10 + math.sqrt(4 - 3 * h)))


@dataclass
class Width:
    """侧面照看不见胸宽。有俯拍照就用量到的，没有就按品种或物种的一般比例。"""
    species: str
    ratio: float | None = None  # 品种的胸宽 ÷ 胸深
    share: float | None = None  # 俯拍照量到的胸宽 ÷ 背长

    def seen(self, runs: list[dict], checked: bool) -> "Width":
        """人工确认过的俯拍照优先，规则和侧面照一样。"""
        found = [run["result"] for run in runs if run["kind"] == "side" and run["state"] == "done" and run["result"].get("share")]
        sure = [result["share"] for result in found if result.get("checked")]
        shares = sure if sure or checked else [result["share"] for result in found]
        return Width(self.species, self.ratio, statistics.median(shares) if shares else None)

    def of(self, raw: dict[str, float]) -> tuple[float, str]:
        """胸宽 ÷ 胸深，以及依据。"""
        if self.share and raw.get("depth") and raw.get("back"):
            ratio = self.share * raw["back"] / raw["depth"]
            if RATIO_RANGE[0] <= ratio <= RATIO_RANGE[1]:
                return ratio, "top"
        return (self.ratio, "breed") if self.ratio else (CHEST_RATIO[self.species], "species")

    def apply(self, raw: dict[str, float]) -> dict[str, float]:
        """测量代码一律按物种的一般比例算围度，这里换成更接近的。只读时换算，所以补拍俯拍照或改品种不用重新处理。"""
        (ratio, source), usual, out = self.of(raw), CHEST_RATIO[self.species], dict(raw)
        for name, now, before in (("chest", ratio, usual), ("waist", (ratio + 0.85) / 2, (usual + 0.85) / 2)):
            if out.get(name):
                out[name] *= around(now) / around(before)
        if source == "top":
            out["width"] = ratio * raw["depth"]
        return out


def scale_of(raw: dict[str, float], tape: dict[str, list[float]], result: dict[str, Any], thick: float = 0, guess: float | None = None) -> tuple[float, str] | None:
    """每单位多少厘米，以及依据。软尺长度最可靠，其次是照片里的比例标记或卡片，再是软尺胸围加上毛厚 thick，最后是体重推出的胸围 guess。"""
    for name in ("back", "height"):
        value = mean(tape.get(name))
        if value and raw.get(name, 0) > 0:
            return value / raw[name], name
    for name, length in (("card", CARD_CM), ("ruler", SIDE_CM)):
        if result.get(name):
            return length / result[name], name
    taped = mean(tape.get("chest"))
    chest = taped or guess
    return ((chest + thick) / raw["chest"], "chest" if taped else "weight") if chest and raw.get("chest", 0) > 0 else None


def outer_sizes(runs: list[dict], tape: dict[str, list[float]], checked: bool = False, thick: float = 0, width: Width | None = None, guess: float | None = None) -> tuple[dict[str, dict[str, float]], dict[str, str]]:
    """每种方法、每个部位的外轮廓厘米数，还没有修正。多张照片取中位数。

    用来定尺度的那个部位等于软尺值本身，不能算作估算，所以去掉。
    有人工确认过标点的照片时只用这些。checked 表示没确认过的一律不用，修正模型用它，避免学到错的标点。
    """
    width = width and width.seen(runs, checked)
    sure = [run for run in runs if run["kind"] == "side" and run["result"].get("checked") and run["result"].get("raw")]
    scans = [run for run in runs if run["kind"] == "scan" and (not checked or run["result"].get("method") == "landmarks")]
    runs = (sure if sure or checked else [run for run in runs if run["kind"] == "side"]) + scans
    values: dict[str, dict[str, list[float]]] = {}
    by: dict[str, str] = {}
    for run in runs:
        result = run["result"]
        raw = result.get("raw")
        if run["state"] != "done" or not raw:
            continue
        if width and run["kind"] == "side":
            raw = width.apply(raw)
        found = scale_of(raw, tape, result, thick, guess)
        seen = values.get("photo", {}).get("back")
        if run["kind"] == "scan" and (not found or found[1] == "chest" or found[1] == "weight" and by.get("photo") != "weight") and seen and raw.get("back"):
            # 3D 模型本身没有大小，借用照片算出的背长。
            found = statistics.median(seen) / raw["back"], "photo"
        if checked and found and found[1] == "chest":
            continue
        if not found:
            continue
        scale, source = found
        method = "scan" if run["kind"] == "scan" else "photo"
        by[method] = source
        base = {"photo": "back", "weight": "chest"}.get(source, source)
        for name, value in raw.items():
            if name != base and value and math.isfinite(value):
                values.setdefault(method, {}).setdefault(name, []).append(value * scale)
    return {method: {name: statistics.median(v) for name, v in dims.items()} for method, dims in values.items()}, by


def estimates(runs: list[dict], tape: dict[str, list[float]], species: str, coat: str, fit: Fit, volume: float = 1.0, ratio: float | None = None, heavy: tuple[float, float] | None = None) -> dict[str, Any]:
    """ratio 是这个品种的胸宽 ÷ 胸深，heavy 是体重推出的胸围和一个标准差。"""
    width = Width(species, ratio)
    outer, by = outer_sizes(runs, tape, thick=2 * math.pi * fit.loft(species, coat) * volume, width=width, guess=heavy and heavy[0])
    seen = width.seen(runs, False)
    sides = [seen.of(run["result"]["raw"]) for run in runs if run["kind"] == "side" and run["state"] == "done" and run["result"].get("raw")]
    found = max(sides, key=lambda side: side[1] == "top", default=seen.of({}))
    out: dict[str, dict[str, Any]] = {}
    for method, dims in outer.items():
        for name, value in dims.items():
            predicted, sigma = fit.predict(species, method, name, coat, value, volume)
            sigma = math.hypot(sigma, SCALE_SIGMA.get(by[method], 0) * predicted)
            if method == "photo" and name in ("chest", "waist"):
                sigma = math.hypot(sigma, WIDTH_SIGMA[found[1]] * predicted)
            entry = {"method": method, "outer": round(value, 2), "value": round(predicted, 2), "sigma": round(sigma, 2)}
            out.setdefault(name, {})[method] = entry
    if heavy:
        out.setdefault("chest", {})["weight"] = {"method": "weight", "outer": None, "value": round(heavy[0], 2), "sigma": round(heavy[1], 2)}
    best = {name: min(found.values(), key=lambda e: e["sigma"]) for name, found in out.items()}
    return {"methods": out, "best": best, "scale": by, "width": {"from": found[1], "ratio": round(found[0], 2), "odd": bool(seen.share and sides and found[1] != "top")}, "checked": any(run["result"].get("checked") for run in runs)}


def warnings(tape: dict[str, list[float]], estimate: dict[str, Any], breed: Breed | None = None) -> list[str]:
    """可能录错的地方。只提醒，不改数据。"""
    out = []
    for name, values in tape.items():
        label = DIMENSIONS[name].label
        if len(values) > 1 and max(values) - min(values) > max(1.0, 0.05 * statistics.fmean(values)):
            out.append(f"{label}几次量的结果相差较大，请再量一次。")
        best = estimate["best"].get(name)
        if best and abs(best["value"] - statistics.fmean(values)) > max(3 * best["sigma"], 0.2 * statistics.fmean(values)):
            out.append(f"{label}软尺是 {statistics.fmean(values):.1f}，估算是 {best['value']:.1f}，相差很多。请检查" + ("软尺和体重是否填错。" if best["method"] == "weight" else "是否填错，或照片标点是否准确。"))
    chests = estimate["methods"].get("chest", {})
    if not tape.get("chest") and "weight" in chests:
        heavy = chests["weight"]
        for method, label in (("photo", "照片"), ("scan", "3D 模型")):
            other = chests.get(method)
            if other and abs(other["value"] - heavy["value"]) > max(0.2 * heavy["value"], 2 * math.hypot(other["sigma"], heavy["sigma"])):
                out.append(f"胸围按{label}算是 {other['value']:.1f}，按体重算是 {heavy['value']:.1f}，相差很多。请检查体重是否填错、标点是否准确，再用软尺量一次胸围。")
    if estimate["width"]["odd"]:
        out.append("俯拍照量出的胸宽和侧面照对不上，没有采用。请检查两张照片的标点。")
    chest, neck, waist = (mean(tape.get(name)) for name in ("chest", "neck", "waist"))
    if chest and breed and breed.chest and not 0.9 * breed.chest[0] <= chest <= 1.1 * breed.chest[1]:
        out.append(f"{breed.name}的胸围一般是 {breed.chest[0]:g} 到 {breed.chest[1]:g} 厘米，这只是 {chest:.1f}。如果是幼年或体型特别，可以不用管，否则请再量一次。")
    if chest and neck and neck >= chest:
        out.append("颈围不应大于胸围，请检查是否填反。")
    if chest and waist and waist > chest * 1.25:
        out.append("腰围比胸围大很多，请检查是否填错。")
    return out
