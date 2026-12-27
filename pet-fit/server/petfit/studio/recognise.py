"""从照片判断猫狗、品种和毛型，全部在本机完成。

SigLIP 2（Apache-2.0）把照片变成一串数字，和品种表里每个品种的文字比较。
文字那一半已经提前算好，存在 pet-fit/reference/breeds.npz，由 tools/breed_prompts.py 生成。
"""
from __future__ import annotations

import base64
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from ..config import REPO
from .breeds import breeds

MODEL = REPO / ".cache/pet-fit-models/siglip2-vision-q4.onnx"
PROMPTS = REPO / "pet-fit/reference/breeds.npz"
SIZE = 224
# 相似度换成概率时的放大倍数，和训练 SigLIP 2 时的数值接近。
SHARPNESS = 100
# 概率低于这个数就不自动填，只列出候选。用带品种标注的公开照片定的，见 README。
SURE = {"species": 0.8, "breed": 0.6, "coat": 0.7}


class Recogniser:
    def __init__(self, model: Path = MODEL):
        import onnxruntime

        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = 4
        self._net = onnxruntime.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])

    def look(self, rgb: np.ndarray, mask: np.ndarray) -> np.ndarray:
        """只看宠物所在的方框，背景里的人和家具会干扰。"""
        ys, xs = np.nonzero(mask)
        pad = 0.08 * max(np.ptp(xs), np.ptp(ys))
        box = (max(0, int(xs.min() - pad)), max(0, int(ys.min() - pad)), min(rgb.shape[1], int(xs.max() + pad) + 1), min(rgb.shape[0], int(ys.max() + pad) + 1))
        small = Image.fromarray(rgb).crop(box).resize((SIZE, SIZE), Image.Resampling.BILINEAR)
        pixels = np.asarray(small, np.float32).transpose(2, 0, 1)[None] / 127.5 - 1
        found = self._net.run(["pooler_output"], {"pixel_values": pixels})[0][0]
        return found / np.linalg.norm(found)


def pack(look: np.ndarray) -> str:
    return base64.b64encode(look.astype("<f2").tobytes()).decode()


def unpack(text: str) -> np.ndarray:
    return np.frombuffer(base64.b64decode(text), "<f2").astype(np.float32)


def judge(looks: list[np.ndarray], prompts: np.ndarray | None = None) -> dict[str, Any]:
    """同一只的几张照片合起来判断。返回最可能的物种、毛型和前三个品种，以及各自的概率。"""
    look = np.mean(looks, axis=0)
    score = (load_prompts() if prompts is None else prompts) @ (look / np.linalg.norm(look)) * SHARPNESS
    share, table = np.exp(score - score.max()), breeds()
    share /= share.sum()

    def total(field: str, only: str | None = None) -> tuple[str, float]:
        sums: dict[str, float] = {}
        for breed, p in zip(table, share):
            if only is None or breed.species == only:
                sums[getattr(breed, field)] = sums.get(getattr(breed, field), 0.0) + float(p)
        best = max(sums, key=sums.__getitem__)
        return best, sums[best] / sum(sums.values())

    species, species_share = total("species")
    coat, coat_share = total("coat", species)
    top = [i for i in np.argsort(-share) if table[i].species == species][:3]
    return {"species": [species, round(species_share, 3)], "coat": [coat, round(coat_share, 3)], "breeds": [[table[i].name, round(float(share[i]), 3)] for i in top]}


def settle(guess: dict[str, Any]) -> dict[str, str]:
    """有把握的才自动填。品种认准了，毛型就用品种表里的。"""
    out: dict[str, str] = {}
    if guess["species"][1] < SURE["species"]:
        return out
    out["species"] = guess["species"][0]
    name, share = guess["breeds"][0]
    if share >= SURE["breed"]:
        return out | {"breed": name, "coat": next(b.coat for b in breeds() if b.name == name)}
    if guess["coat"][1] >= SURE["coat"]:
        out["coat"] = guess["coat"][0]
    return out


def load_prompts() -> np.ndarray:
    global _prompts
    if _prompts is None:
        with np.load(PROMPTS, allow_pickle=False) as data:
            if data["prompts"].tolist() != [breed.prompt for breed in breeds()]:
                raise RuntimeError("品种表改过了，请重新运行 tools/breed_prompts.py")
            _prompts = data["values"].astype(np.float32)
    return _prompts


_prompts: np.ndarray | None = None
