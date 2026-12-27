"""品种表：毛型、毛量和常见胸围。目录在 pet-fit/reference/breeds.csv，除胸围外都是判断值。

ratio 是胸宽 ÷ 胸深，没有填的按物种的一般比例算。宽窄的方向参考过公开的 CT 测量，数值是判断。"""
from __future__ import annotations

import csv
import re
from dataclasses import dataclass
from functools import cache
from pathlib import Path

from ..config import REPO

TABLE = REPO / "pet-fit/reference/breeds.csv"


@dataclass(frozen=True)
class Breed:
    name: str
    species: str
    coat: str
    # 1 是这种毛型的标准毛量。
    volume: float
    chest: tuple[float, float] | None
    prompt: str
    ratio: float | None = None

    @property
    def base(self) -> str:
        return re.sub(r"（.*?）", "", self.name)


@cache
def breeds(path: Path = TABLE) -> tuple[Breed, ...]:
    with path.open(encoding="utf-8", newline="") as file:
        return tuple(Breed(row["name"], row["species"], row["coat"], float(row["volume"]), (float(row["chest_low"]), float(row["chest_high"])) if row["chest_low"] else None, row["prompt"], float(row["ratio"]) if row["ratio"] else None) for row in csv.DictReader(file))


def find(text: str, species: str, coat: str) -> Breed | None:
    """按用户填的品种找。名字相同的优先，其次是互相包含的，例如“金毛寻回犬”对“金毛”。毛型不同的不算。"""
    text = text.strip()
    if not text:
        return None
    same = [b for b in breeds() if b.species == species and b.coat == coat]
    exact = [b for b in same if text in (b.name, b.base) or text in b.base.split("／")]
    near = [b for b in same if any(part in text or (len(text) > 1 and text in part) for part in b.base.split("／"))]
    return next(iter(exact), None) or max(near, key=lambda b: len(b.base), default=None)


def volume(text: str, species: str, coat: str) -> float:
    found = find(text, species, coat)
    return found.volume if found else 1.0


def ratio(text: str, species: str, coat: str) -> float | None:
    """胸宽 ÷ 胸深。这个品种没有特别说明时返回 None。"""
    found = find(text, species, coat)
    return found.ratio if found else None
