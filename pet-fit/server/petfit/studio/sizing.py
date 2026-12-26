"""按尺寸推荐尺码。

胸背：软尺胸围直接对尺码，不另加毛厚。
衣服：软尺胸围 + 活动空间 + 给毛留的一部分空间，再对衣服内围。
规则和数值来自项目里的“毛发影响基准”临时版，多数是判断值。尺码表可以在页面上换成自家的。
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

from ..config import REPO
from ..pipeline import UserError
from .db import Database
from .names import NECK_FUR

DEFAULT = REPO / "pet-fit/reference/sizes.json"
KINDS = {"harness": "胸背", "clothes": "衣服"}
COLUMNS = {"harness": ("chestLow", "chestHigh", "neckLow", "neckHigh"), "clothes": ("chest", "neck", "length")}
# 衣服的活动空间：至少 2.5 厘米（商家规则），大型犬按胸围的 6%。
EASE, EASE_SHARE = 2.5, 0.06
# 衣服里保留多少蓬松的毛。0 是完全压平。
KEEP = 0.3


def charts(db: Database) -> dict[str, Any]:
    row = db.one("SELECT value FROM settings WHERE name='charts'")
    return {"own": bool(row), "charts": json.loads(row["value"] if row else DEFAULT.read_text(encoding="utf-8"))}


def save(db: Database, values: Any) -> None:
    clean = check(values)
    db.all("INSERT INTO settings (name, value) VALUES ('charts', ?) ON CONFLICT(name) DO UPDATE SET value=excluded.value", json.dumps(clean, ensure_ascii=False))


def reset(db: Database) -> None:
    db.all("DELETE FROM settings WHERE name='charts'")


def check(values: Any) -> list[dict[str, Any]]:
    if not isinstance(values, list) or not 0 < len(values) <= 100:
        raise UserError("至少要有一款商品。")
    out = []
    for chart in values:
        if not isinstance(chart, dict) or chart.get("kind") not in KINDS or not isinstance(chart.get("rows"), list):
            raise UserError("尺码表格式不对。")
        name = str(chart.get("name") or "").strip()[:60]
        if not name or not chart["rows"]:
            raise UserError("每款商品都要有名字和至少一个尺码。")
        rows, columns = [], COLUMNS[chart["kind"]]
        for row in chart["rows"][:60]:
            size = str(row.get("size") or "").strip()[:20]
            try:
                numbers = {column: None if row.get(column) in (None, "") and not column.startswith("chest") else float(row.get(column)) for column in columns}
            except (TypeError, ValueError):
                raise UserError(f"“{name}”的 {size or '某个尺码'} 有数字没填对，胸围必须填。") from None
            if not size or any(n is not None and not 1 <= n <= 200 for n in numbers.values()):
                raise UserError(f"“{name}”的 {size or '某个尺码'} 不对：要有尺码名，数字以厘米为单位。")
            if chart["kind"] == "harness" and numbers["chestLow"] >= numbers["chestHigh"]:
                raise UserError(f"“{name}”的 {size} 不对：胸围下限要小于上限。")
            rows.append({"size": size, **numbers})
        key = "chestHigh" if chart["kind"] == "harness" else "chest"
        if any(a[key] >= b[key] for a, b in zip(rows, rows[1:])):
            raise UserError(f"“{name}”的尺码要从小到大排。")
        out.append({"kind": chart["kind"], "name": name, "rows": rows})
    return out


def pick_harness(rows: list[dict], chest: float) -> dict | None:
    """相邻两码重叠的部分，从中间分开。"""
    if not rows[0]["chestLow"] <= chest <= max(row["chestHigh"] for row in rows):
        return None
    chosen = rows[0]
    for before, row in zip(rows, rows[1:]):
        if chest >= (row["chestLow"] + before["chestHigh"]) / 2:
            chosen = row
    return chosen


def pick_clothes(rows: list[dict], chest: float) -> dict | None:
    """最小的能穿进去的一码。比最小码还小三分之一以上就不推荐。"""
    return None if chest < rows[0]["chest"] * 2 / 3 else next((row for row in rows if row["chest"] >= chest), None)


def recommend(charts: list[dict], sizes: dict[str, tuple[float, float]], fur: float) -> list[dict[str, Any]]:
    """sizes 是软尺意义上的胸围、颈围、背长：（厘米，一个标准差），软尺量的标准差是 0。fur 是胸部蓬松层厚度。

    胸围不确定时，按加减一个标准差给出范围。
    """
    if "chest" not in sizes:
        return []
    chest, sigma = sizes["chest"]
    neck, back = (sizes[name][0] if name in sizes else None for name in ("neck", "back"))
    keep, out = 2 * math.pi * fur * KEEP, []
    for chart in charts:
        rows, notes = chart["rows"], []
        if chart["kind"] == "harness":
            pick = lambda value: pick_harness(rows, value)
            found = pick(chest)
            if found and neck:
                if found["neckHigh"] is not None and neck > found["neckHigh"]:
                    notes.append("颈部偏紧")
                elif found["neckLow"] is not None and neck < found["neckLow"]:
                    notes.append("颈部偏松，注意防挣脱")
        else:
            pick = lambda value: pick_clothes(rows, value + max(EASE, value * EASE_SHARE) + keep)
            found = pick(chest)
            if found and neck and found["neck"] is not None and neck + EASE + keep * NECK_FUR > found["neck"]:
                notes.append("颈部偏紧")
            if found and back and found["length"] is not None:
                if back > found["length"] * 1.1:
                    notes.append("衣长偏短")
                elif back < found["length"] * 0.85:
                    notes.append("衣长偏长")
        ends = [end["size"] if end else None for end in (pick(max(0, chest - sigma)), pick(chest + sigma))]
        out.append({"kind": chart["kind"], "product": chart["name"], "size": found["size"] if found else None, "range": ends if ends[0] != ends[1] else None, "notes": notes})
    return out
