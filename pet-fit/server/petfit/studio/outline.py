"""抠图和关节点。BiRefNet lite（MIT）抠出轮廓，RTMPose（Apache-2.0，用 AP-10K 训练）找出脖子、尾根和四条腿。

没有下载这两个模型时，平台退回只看轮廓的老办法，能自动标点的照片会少很多。
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

from ..config import REPO
from ..segment import PetSegmenter, _box, _grow, _largest

FOLDER = REPO / ".cache/pet-fit-models"
CUTTER, POSER = FOLDER / "birefnet-lite-512.onnx", FOLDER / "rtmpose-animal.tflite"
CUT_SIZE, POSE_SIZE = 512, 256
MEAN, STD = np.array([123.675, 116.28, 103.53], np.float32), np.array([58.395, 57.12, 57.375], np.float32)
# 关节顺序同 core/silhouette.ts 的 JOINTS。
NECK, TAIL, LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_HIP, RIGHT_HIP = 3, 4, 5, 8, 11, 14
EYES, NOSE = [0, 1], 2
TRUNK = [NECK, TAIL, LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_HIP, RIGHT_HIP]
# 平均把握低于它，画面里多半没有完整的猫狗。
SURE = 0.6


@dataclass
class Outline:
    mask: np.ndarray  # 0/255
    joints: np.ndarray  # 17 × (x, y, 把握)

    @property
    def sure(self) -> float:
        return float(self.joints[:, 2].mean())


class Outliner:
    def __init__(self, segmenter: PetSegmenter, cutter: Path = CUTTER, poser: Path = POSER):
        import onnxruntime
        from ai_edge_litert.interpreter import Interpreter

        options = onnxruntime.SessionOptions()
        options.log_severity_level = 3
        # 用完就还内存。留着的话会一直占 3.5 GB，只快一成多。
        options.enable_cpu_mem_arena = False
        self._rough = segmenter
        self._cutter = onnxruntime.InferenceSession(str(cutter), options, providers=["CPUExecutionProvider"])
        self._poser = Interpreter(str(poser), num_threads=4)
        self._poser.allocate_tensors()
        self._in = self._poser.get_input_details()[0]["index"]
        self._out = [detail["index"] for detail in self._poser.get_output_details()]

    def find(self, rgb: np.ndarray) -> Outline | None:
        """没有看到猫狗时返回 None。"""
        whole = self._trace(rgb, (0, 0, rgb.shape[1], rgb.shape[0]))
        if whole and whole.sure >= SURE:
            return whole
        # 粗糙的模型只认得出猫狗在哪里。它也没看到，就当作没有。
        rough = self._rough.mask(rgb)
        box = None if rough is None else _box(rough > 0, 0.0)
        if not box:
            return None
        # 抠出来的主要是猫狗：多半是大头照或趴着，再看一次也一样。否则是旁边的人或东西，只看猫狗那一块。
        if whole and np.logical_and(whole.mask, rough).sum() > 0.7 * np.logical_or(whole.mask, rough).sum():
            return whole
        near = self._trace(rgb, _grow(box, rgb.shape[1], rgb.shape[0], 0.2))
        return max((outline for outline in (whole, near) if outline), key=lambda outline: outline.sure, default=None)

    def rank(self, frames: list[np.ndarray]) -> list[int]:
        """视频的画面里，哪几张最像正侧面。只用快的模型。"""
        order = []
        for i, rgb in enumerate(frames):
            rough = self._rough.mask(rgb)
            box = None if rough is None else _box(rough > 0, 0.0)
            if not box:
                continue
            joints = self.joints(rgb, box)
            x, long = joints[:, 0], abs(joints[[LEFT_SHOULDER, RIGHT_SHOULDER], 0].mean() - joints[TAIL, 0]) + 1e-6
            aside = abs(x[LEFT_SHOULDER] - x[RIGHT_SHOULDER] + x[LEFT_HIP] - x[RIGHT_HIP]) / 2 / long
            order.append((bool(joints[TRUNK, 2].min() < 0.4), aside, i))
        return [i for *_, i in sorted(order)]

    def _trace(self, rgb: np.ndarray, box: tuple[int, int, int, int]) -> Outline | None:
        x0, y0, x1, y1 = box
        crop = rgb[y0:y1, x0:x1]
        small = (cv2.resize(crop, (CUT_SIZE, CUT_SIZE), interpolation=cv2.INTER_AREA).astype(np.float32) - MEAN) / STD
        score = self._cutter.run(None, {self._cutter.get_inputs()[0].name: small.transpose(2, 0, 1)[None]})[0][0, 0].astype(np.float32)
        # 模型给的是 sigmoid 之前的值，0 就是一半的概率。
        inside = _largest(cv2.resize(score, (crop.shape[1], crop.shape[0]), interpolation=cv2.INTER_LINEAR) > 0)
        found = _box(inside, 0.01)
        if not found:
            return None
        mask = np.zeros(rgb.shape[:2], np.uint8)
        mask[y0:y1, x0:x1][inside] = 255
        return Outline(mask, self.joints(rgb, (x0 + found[0], y0 + found[1], x0 + found[2], y0 + found[3])))

    def joints(self, rgb: np.ndarray, box: tuple[int, int, int, int]) -> np.ndarray:
        x0, y0, x1, y1 = box
        side = 1.25 * max(x1 - x0, y1 - y0)
        left, top, step = (x0 + x1 - side) / 2, (y0 + y1 - side) / 2, side / POSE_SIZE
        crop = cv2.warpAffine(rgb, np.array([[step, 0, left], [0, step, top]], np.float32), (POSE_SIZE, POSE_SIZE), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP)
        self._poser.set_tensor(self._in, ((crop.astype(np.float32) - MEAN) / STD).transpose(2, 0, 1)[None])
        self._poser.invoke()
        # 横竖各一条分布，每像素分成两格。
        across, down = (self._poser.get_tensor(index)[0] for index in self._out)
        return np.stack([across.argmax(1) / 2 * step + left, down.argmax(1) / 2 * step + top, np.minimum(across.max(1), down.max(1))], 1)
