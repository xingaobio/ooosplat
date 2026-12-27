"""比例标记：打印一张带黑白方块的纸，和宠物一起拍，就能自动算出真实大小，不用量背长。"""
from __future__ import annotations

import io

import cv2
import numpy as np
from PIL import Image

SIDE_CM, ID = 10.0, 7
_words = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)


def _corners(rgb: np.ndarray) -> np.ndarray | None:
    corners, ids, _ = cv2.aruco.ArucoDetector(_words).detectMarkers(cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY))
    return next((quad[0] for quad, id in zip(corners, [] if ids is None else ids.flatten()) if id == ID), None)


def find_ruler(rgb: np.ndarray) -> float | None:
    """标记边长占多少像素。斜得厉害时量不准，当作没有。"""
    quad = _corners(rgb)
    if quad is None:
        return None
    sides = np.linalg.norm(quad - np.roll(quad, 1, axis=0), axis=1)
    return float(sides.mean()) if sides.min() > 20 and sides.min() > 0.85 * sides.max() else None


def hide_ruler(rgb: np.ndarray) -> np.ndarray:
    """抠图前用旁边的颜色盖住标记，免得把它和宠物抠在一起。"""
    quad = _corners(rgb)
    if quad is None:
        return rgb
    centre = quad.mean(0)
    # 连同四周留的白边。
    paper, around = (cv2.fillConvexPoly(np.zeros(rgb.shape[:2], np.uint8), np.round((quad - centre) * grow + centre).astype(np.int32), 1) > 0 for grow in (1.35, 1.7))
    ring = around & ~paper
    out = rgb.copy()
    out[paper] = np.median(rgb[ring], axis=0) if ring.any() else 127
    return out


def sheet() -> bytes:
    """A4 纸，300 dpi。下面一条 10 厘米的线用来检查打印有没有缩放。"""
    dot = 300 / 2.54
    page = np.full((round(29.7 * dot), round(21 * dot)), 255, np.uint8)
    side, x, y = round(SIDE_CM * dot), round(5.5 * dot), round(6 * dot)
    page[y : y + side, x : x + side] = cv2.aruco.generateImageMarker(_words, ID, side)
    line = y + side + round(3 * dot)
    page[line : line + 6, x : x + side] = 0
    for end in (x, x + side - 6):
        page[line - 40 : line + 46, end : end + 6] = 0
    cv2.putText(page, "10 cm", (x + side // 2 - 130, line - 30), cv2.FONT_HERSHEY_SIMPLEX, 3, 0, 6)
    out = io.BytesIO()
    Image.fromarray(page).save(out, "PDF", resolution=300)
    return out.getvalue()
