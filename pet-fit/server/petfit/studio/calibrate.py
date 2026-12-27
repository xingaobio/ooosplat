"""用实测数据修正估算。

模型：软尺值 = k × 外轮廓 − 放大倍数 × 毛量 × 毛的蓬松厚度
k 按“物种 + 方法 + 部位”各一个，初始为 1；毛厚按“物种 + 毛型”各一个，初始为经验值。
它是带先验的线性回归：数据少时结果贴近初始值，数据多了才逐渐由数据决定，所以几只狗也不会算出离谱的结果。

误差用“留一只”检验：预测某只时完全不用它的数据，避免自己考自己。
"""
from __future__ import annotations

import math
from collections import Counter, defaultdict
from dataclasses import dataclass
from typing import Any

import numpy as np

from .names import DIMENSIONS, NECK_FUR, loft_start

# 没有实测数据时，k 的一个标准差，以及单次估算的相对误差。初始经验值。
K_SIGMA = {"photo": 0.10, "scan": 0.05}
NOISE = {"photo": 0.05, "scan": 0.03}
# 噪声估计里，先验相当于多少条数据。
NOISE_WEIGHT = 8
# 少于这个数时检验结果不稳定，界面会提醒。
ENOUGH_PETS = 10
MIN_PETS = 3


@dataclass(frozen=True)
class Sample:
    pet: str
    code: str
    record: str
    species: str
    coat: str
    method: str
    name: str
    outer: float
    tape: float
    # 这个品种、这个季节的毛量，1 是这种毛型的标准毛量。
    volume: float = 1.0


def key(*parts: str) -> str:
    return "/".join(parts)


@dataclass
class Fit:
    """keys 是数据里出现过的参数；其余的一律用初始值。"""
    keys: list[str]
    mean: np.ndarray
    cov: np.ndarray
    noise: dict[str, float]

    @staticmethod
    def default() -> "Fit":
        return Fit([], np.zeros(0), np.zeros((0, 0)), dict(NOISE))

    def to_json(self) -> dict[str, Any]:
        return {"keys": self.keys, "mean": self.mean.tolist(), "cov": self.cov.tolist(), "noise": self.noise}

    @staticmethod
    def from_json(data: dict[str, Any]) -> "Fit":
        n = len(data["keys"])
        return Fit(data["keys"], np.array(data["mean"], float), np.array(data["cov"], float).reshape(n, n), data["noise"])

    def predict(self, species: str, method: str, name: str, coat: str, outer: float, volume: float = 1.0) -> tuple[float, float]:
        """返回厘米数和一个标准差。"""
        value, variance = 0.0, (self.noise[method] * outer) ** 2
        row = np.zeros(len(self.keys))
        for part, factor in design(species, method, name, coat, outer, volume):
            if part in self.keys:
                row[self.keys.index(part)] = factor
            else:
                start, sigma = prior(part)
                value += factor * start
                variance += (factor * sigma) ** 2
        value += float(row @ self.mean)
        variance += float(row @ self.cov @ row)
        return max(0.0, value), math.sqrt(max(0.0, variance))

    def loft(self, species: str, coat: str) -> float:
        """胸部标准毛量的蓬松厚度。"""
        part = key("loft", species, coat)
        return max(0.0, float(self.mean[self.keys.index(part)])) if part in self.keys else prior(part)[0]


def prior(part: str) -> tuple[float, float]:
    kind, species, *rest = part.split("/")
    return (1.0, K_SIGMA[rest[0]]) if kind == "k" else loft_start(species, rest[0])


def design(species: str, method: str, name: str, coat: str, outer: float, volume: float = 1.0) -> list[tuple[str, float]]:
    out = [(key("k", species, method, name), outer)]
    if DIMENSIONS[name].loft:
        out.append((key("loft", species, coat), -DIMENSIONS[name].loft * volume * (NECK_FUR if name == "neck" else 1)))
    return out


class System:
    """法方程，按每只的贡献分开存，留一检验时减掉那一只即可。"""

    def __init__(self, samples: list[Sample], noise: dict[str, float]):
        self.samples, self.noise = samples, noise
        rows = [design(s.species, s.method, s.name, s.coat, s.outer, s.volume) for s in samples]
        self.keys = sorted({part for row in rows for part, _ in row})
        place, n = {part: i for i, part in enumerate(self.keys)}, len(self.keys)
        self.x = np.zeros((len(samples), n))
        for i, row in enumerate(rows):
            for part, factor in row:
                self.x[i, place[part]] = factor
        # 同一只有多条记录时权重平分，不让数据多的那只带偏结果。
        repeats = Counter((s.pet, s.method, s.name) for s in samples)
        self.weight = np.array([1 / ((noise[s.method] * s.outer) ** 2 * repeats[s.pet, s.method, s.name]) for s in samples])
        self.tape = np.array([s.tape for s in samples])
        start, sigma = (np.array([prior(part)[i] for part in self.keys]) for i in (0, 1))
        self.precision = np.diag(1 / sigma**2) if n else np.zeros((0, 0))
        self.pull = start / sigma**2 if n else np.zeros(0)
        more = self.gathered(np.ones(len(samples), bool))
        self.precision, self.pull = self.precision + more[0], self.pull + more[1]

    def gathered(self, chosen: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        x, w = self.x[chosen], self.weight[chosen]
        return (x.T * w) @ x, x.T @ (w * self.tape[chosen])

    def fit(self) -> Fit:
        cov = np.linalg.inv(self.precision) if self.keys else self.precision
        return Fit(self.keys, cov @ self.pull, cov, dict(self.noise))

    def held_out(self) -> list[float]:
        """每只都用其他只的数据来预测。"""
        out, pets = np.zeros(len(self.samples)), np.array([s.pet for s in self.samples])
        for pet in set(pets):
            mine = pets == pet
            less, pull = self.gathered(mine)
            out[mine] = self.x[mine] @ np.linalg.solve(self.precision - less, self.pull - pull)
        return np.maximum(out, 0).tolist()


def train(samples: list[Sample]) -> Fit:
    guesses = System(samples, NOISE).held_out()
    noise = {}
    for method, start in NOISE.items():
        errors = [((guess - s.tape) / s.outer) ** 2 for guess, s in zip(guesses, samples) if s.method == method]
        noise[method] = math.sqrt((NOISE_WEIGHT * start**2 + sum(errors)) / (NOISE_WEIGHT + len(errors)))
    return System(samples, noise).fit()


def summary(pairs: list[tuple[float, float]]) -> dict[str, float] | None:
    """(估算, 软尺) → 平均误差和偏向。"""
    if not pairs:
        return None
    errors = [guess - tape for guess, tape in pairs]
    return {"mae": round(sum(map(abs, errors)) / len(errors), 2), "bias": round(sum(errors) / len(errors), 2)}


def evaluate(samples: list[Sample], current: Fit, used: set[str]) -> dict[str, Any]:
    """并排比较：不修正；重新修正（留一只检验）；以及启用中的版本在它没见过的猫狗上的表现。"""
    default = Fit.default()
    plain = [default.predict(s.species, s.method, s.name, s.coat, s.outer, s.volume)[0] for s in samples]
    after = System(samples, NOISE).held_out() if samples else []
    fresh = {i: current.predict(s.species, s.method, s.name, s.coat, s.outer, s.volume)[0] for i, s in enumerate(samples) if s.pet not in used}
    groups: dict[tuple, list[int]] = defaultdict(list)
    for i, s in enumerate(samples):
        groups[s.species, s.method, s.name].append(i)
    order, table = list(DIMENSIONS), []
    for (species, method, name), rows in sorted(groups.items(), key=lambda g: (g[0][0] != "dog", g[0][1], order.index(g[0][2]))):
        table.append({"species": species, "method": method, "name": name, "pets": len({samples[i].pet for i in rows}), "count": len(rows),
                      "plain": summary([(plain[i], samples[i].tape) for i in rows]), "retrained": summary([(after[i], samples[i].tape) for i in rows]),
                      "fresh": summary([(fresh[i], samples[i].tape) for i in rows if i in fresh])})

    def percent(values: dict[int, float]) -> float | None:
        return round(100 * sum(abs(v - samples[i].tape) / samples[i].tape for i, v in values.items()) / len(values), 2) if values else None

    return {
        "pets": len({s.pet for s in samples}), "count": len(samples), "table": table,
        "percent": {"plain": percent(dict(enumerate(plain))), "retrained": percent(dict(enumerate(after))), "fresh": percent(fresh)},
        "samples": [{"pet": s.pet, "code": s.code, "species": s.species, "method": s.method, "name": s.name, "tape": round(s.tape, 2), "plain": round(a, 2), "retrained": round(c, 2)}
                    for s, a, c in zip(samples, plain, after)],
    }


def describe(fit: Fit) -> list[dict[str, Any]]:
    """给人看的参数表。"""
    out = []
    for part, value, variance in zip(fit.keys, fit.mean, np.diag(fit.cov)):
        kind, species, *rest = part.split("/")
        start, _ = prior(part)
        out.append({"kind": kind, "species": species, "what": rest, "value": round(float(value), 3), "sigma": round(math.sqrt(max(0, variance)), 3), "start": start})
    return out
