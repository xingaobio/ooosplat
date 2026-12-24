"""抠出宠物。DeepLab v3（Apache-2.0）找到狗或猫，GrabCut 把边缘贴到像素。"""
from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np

# PASCAL VOC 类别
CAT, DOG = 8, 12
SIZE = 257


class PetSegmenter:
    def __init__(self, model: Path):
        from ai_edge_litert.interpreter import Interpreter

        self._net = Interpreter(str(model), num_threads=4)
        self._net.allocate_tensors()
        self._in = self._net.get_input_details()[0]["index"]
        self._out = self._net.get_output_details()[0]["index"]

    def _score(self, rgb: np.ndarray) -> np.ndarray:
        """每个像素属于猫或狗的概率。两类相加，因为模型常把小狗认成猫。"""
        h, w = rgb.shape[:2]
        side = max(h, w)
        canvas = np.full((side, side, 3), 127, np.uint8)
        y, x = (side - h) // 2, (side - w) // 2
        canvas[y : y + h, x : x + w] = rgb
        small = cv2.resize(canvas, (SIZE, SIZE), interpolation=cv2.INTER_AREA).astype(np.float32) / 127.5 - 1
        self._net.set_tensor(self._in, small[None])
        self._net.invoke()
        logits = self._net.get_tensor(self._out)[0]
        exp = np.exp(logits - logits.max(-1, keepdims=True))
        pet = (exp[..., CAT] + exp[..., DOG]) / exp.sum(-1)
        return cv2.resize(pet, (side, side), interpolation=cv2.INTER_LINEAR)[y : y + h, x : x + w]

    def mask(self, rgb: np.ndarray) -> np.ndarray | None:
        """返回 0/255 蒙版。没有看到宠物时返回 None。"""
        h, w = rgb.shape[:2]
        box = _box(_largest(self._score(rgb) > 0.5), 0.002)
        if box is None:
            return None
        # 放大到宠物所在区域再认一次，边缘会细很多。
        x0, y0, x1, y1 = _grow(box, w, h, 0.2)
        crop = rgb[y0:y1, x0:x1]
        score = self._score(crop)
        if _box(_largest(score > 0.5), 0.01) is None:
            return None
        out = np.zeros((h, w), np.uint8)
        out[y0:y1, x0:x1] = _refine(crop, score)
        return out


def _largest(binary: np.ndarray) -> np.ndarray:
    count, labels, stats, _ = cv2.connectedComponentsWithStats(binary.astype(np.uint8))
    return labels == 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA])) if count > 1 else np.zeros_like(binary, bool)


def _box(binary: np.ndarray, least: float) -> tuple[int, int, int, int] | None:
    if binary.mean() < least:
        return None
    ys, xs = np.nonzero(binary)
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def _grow(box: tuple[int, int, int, int], w: int, h: int, share: float) -> tuple[int, int, int, int]:
    x0, y0, x1, y1 = box
    pad = int(max(x1 - x0, y1 - y0) * share)
    return max(0, x0 - pad), max(0, y0 - pad), min(w, x1 + pad), min(h, y1 + pad)


def _refine(crop: np.ndarray, score: np.ndarray) -> np.ndarray:
    scale = min(1.0, 480 / max(crop.shape[:2]))
    size = (max(1, round(crop.shape[1] * scale)), max(1, round(crop.shape[0] * scale)))
    small, prob = cv2.resize(crop, size, interpolation=cv2.INTER_AREA), cv2.resize(score, size)
    rough = _largest(prob > 0.5)
    band = max(3, max(size) // 40) | 1
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (band, band))
    near = cv2.dilate(rough.astype(np.uint8), kernel, iterations=2) > 0
    labels = np.full(rough.shape, cv2.GC_BGD, np.uint8)
    labels[near] = cv2.GC_PR_BGD
    labels[rough] = cv2.GC_PR_FGD
    labels[(cv2.erode(rough.astype(np.uint8), kernel) > 0) & (prob > 0.9)] = cv2.GC_FGD
    result = rough
    if (labels == cv2.GC_FGD).any() and (labels == cv2.GC_BGD).any():
        cv2.grabCut(cv2.cvtColor(small, cv2.COLOR_RGB2BGR), labels, None, np.zeros((1, 65)), np.zeros((1, 65)), 3, cv2.GC_INIT_WITH_MASK)
        cut = _largest((labels == cv2.GC_FGD) | (labels == cv2.GC_PR_FGD))
        # 毛色和背景太像时 GrabCut 会吃掉身体，此时保留网络的结果。
        if np.logical_and(cut, rough).sum() > 0.75 * np.logical_or(cut, rough).sum():
            result = cut
    full = cv2.resize(result.astype(np.float32), (crop.shape[1], crop.shape[0]), interpolation=cv2.INTER_LINEAR)
    return ((full > 0.5) * 255).astype(np.uint8)
