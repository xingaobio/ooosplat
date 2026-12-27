"""用体重推狗的胸围。

身体越重，胸围大约按体重的立方根变大，不同品种的狗差别很小。
数据是公开论文里软尺量的狗（reference/weight-chest.csv）和参考目录里的真狗。
fit() 重新算系数，测试保证它和下面写的一致。猫还没有同时有体重和胸围的公开数据。
"""
from __future__ import annotations

import csv
import math
from datetime import date
from pathlib import Path

import numpy as np

from ..config import REPO
from .references import read_catalogue

DATA = REPO / "pet-fit/reference/weight-chest.csv"
# 胸围（厘米，软尺）= SCALE × 体重（公斤）的 POWER 次方。
SCALE, POWER = 22.96, 0.358
# 换成没见过的品种时误差约 5.7%。
SIGMA = 0.06
# 幼犬，或体重超出数据范围的，没有核对过，放宽。
UNSURE = 0.1
RANGE = (1.2, 38.0)
GROWN_DAYS = 270


def chest(species: str, weight: float | None, birth: str = "", when: str = "") -> tuple[float, float] | None:
    """软尺意义上的胸围和一个标准差，厘米。"""
    if species != "dog" or not weight:
        return None
    young = bool(birth and when) and (date.fromisoformat(when) - date.fromisoformat(birth)).days < GROWN_DAYS
    value = SCALE * weight ** POWER
    return value, value * (SIGMA if RANGE[0] <= weight <= RANGE[1] and not young else UNSURE)


def samples(path: Path = DATA) -> list[tuple[str, str, float, float]]:
    """（来源，品种，体重，胸围）。"""
    with path.open(encoding="utf-8", newline="") as file:
        rows = [("paper", row["breed"], float(row["weight"]), float(row["chest"])) for row in csv.DictReader(file)]
    # 同一只狗在目录里可能有几张照片。
    shop = {tuple(item["sizes"].get(name) for name in ("weight", "chest", "neck", "back")): item["breed"] for item in read_catalogue() if item["kind"] == "live" and item["species"] == "dog"}
    return rows + [("shop", breed, sizes[0], sizes[1]) for sizes, breed in shop.items() if sizes[0] and sizes[1]]


def fit(rows: list[tuple[str, str, float, float]]) -> tuple[float, float]:
    """对数直线。每个品种的总份量按只数的平方根算，免得几百只法斗说了算。"""
    groups = [row[:2] for row in rows]
    share = np.array([groups.count(group) ** -0.25 for group in groups])
    x, y = (np.log([row[i] for row in rows]) for i in (2, 3))
    start, power = np.linalg.lstsq(np.c_[share, x * share], y * share, rcond=None)[0]
    return math.exp(start), float(power)
