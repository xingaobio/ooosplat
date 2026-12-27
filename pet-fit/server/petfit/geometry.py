"""读取 COLMAP 文本模型、裁剪泼溅点，并把模型转正。"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np


@dataclass
class View:
    name: str
    camera: int
    rotation: np.ndarray  # 世界 → 相机
    translation: np.ndarray

    @property
    def centre(self) -> np.ndarray:
        return -self.rotation.T @ self.translation


def rotation_from_quaternion(q: np.ndarray) -> np.ndarray:
    w, x, y, z = np.asarray(q, float) / np.linalg.norm(q)
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ])


def quaternion_from_rotation(m: np.ndarray) -> list[float]:
    """返回 [x, y, z, w]，与 PlayCanvas 一致。"""
    k = np.array([
        [m[0, 0] - m[1, 1] - m[2, 2], 0, 0, 0],
        [m[1, 0] + m[0, 1], m[1, 1] - m[0, 0] - m[2, 2], 0, 0],
        [m[2, 0] + m[0, 2], m[2, 1] + m[1, 2], m[2, 2] - m[0, 0] - m[1, 1], 0],
        [m[2, 1] - m[1, 2], m[0, 2] - m[2, 0], m[1, 0] - m[0, 1], np.trace(m)],
    ]) / 3
    values, vectors = np.linalg.eigh(k)
    q = vectors[:, np.argmax(values)]
    return [float(v) for v in (q if q[3] >= 0 else -q)]


def _rows(path: Path) -> list[str]:
    return [line for line in path.read_text().splitlines() if not line.startswith("#")]


def read_views(model: Path) -> list[View]:
    out = []
    for line in _rows(model / "images.txt")[::2]:
        if not line.strip():
            continue
        cells = line.split(maxsplit=9)
        out.append(View(cells[9], int(cells[8]), rotation_from_quaternion(np.array(cells[1:5], float)), np.array(cells[5:8], float)))
    return out


def read_cameras(model: Path) -> dict[int, tuple[int, int, float, float, float]]:
    """只用于判断点是否落在蒙版里，畸变可以忽略。返回宽、高、焦距、主点。"""
    out = {}
    for line in filter(str.strip, _rows(model / "cameras.txt")):
        cells = line.split()
        if cells[1] != "SIMPLE_RADIAL":
            raise ValueError(f"不支持的相机模型 {cells[1]}")
        out[int(cells[0])] = (int(cells[2]), int(cells[3]), *map(float, cells[4:7]))
    return out


def subject_share(points: np.ndarray, views: list[View], cameras: dict, masks: dict[str, np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
    """每个点在看得到它的画面里，落在宠物蒙版内的比例，以及看到它的画面数。"""
    hit, seen = np.zeros(len(points)), np.zeros(len(points))
    for view in views:
        mask = masks.get(view.name)
        if mask is None:
            continue
        w, h, f, cx, cy = cameras[view.camera]
        p = points @ view.rotation.T + view.translation
        front = p[:, 2] > 1e-6
        z = np.where(front, p[:, 2], 1)
        u, v = f * p[:, 0] / z + cx, f * p[:, 1] / z + cy
        inside = front & (u >= 0) & (u < w) & (v >= 0) & (v < h)
        sx, sy = mask.shape[1] / w, mask.shape[0] / h
        seen += inside
        hit[inside] += mask[(v[inside] * sy).astype(int), (u[inside] * sx).astype(int)] > 0
    return np.where(seen > 0, hit / np.maximum(seen, 1), 0), seen


def filter_points(model: Path, keep_share: float, views: list[View], cameras: dict, masks: dict[str, np.ndarray]) -> np.ndarray:
    """只留宠物身上的稀疏点，作为训练起点。返回留下的坐标。"""
    path = model / "points3D.txt"
    rows = [line.split(maxsplit=8) for line in filter(str.strip, _rows(path))]
    points = np.array([row[1:4] for row in rows], float).reshape(-1, 3)
    share, seen = subject_share(points, views, cameras, masks)
    keep = (share >= keep_share) & (seen >= 3)
    path.write_text("".join(" ".join(row[:8]) + "\n" for row, ok in zip(rows, keep) if ok))
    # 图像里的二维点引用了被删掉的编号，清空即可，训练不使用它们。
    images = _rows(model / "images.txt")
    (model / "images.txt").write_text("".join(line + "\n\n" for line in images[::2] if line.strip()))
    return points[keep]


def add_hull_points(model: Path, points: np.ndarray, views: list[View], cameras: dict, masks: dict[str, np.ndarray], load, grid: int = 96) -> int:
    """在各画面轮廓围出的体积表面补点，颜色取自最近的画面。返回补了多少点。"""
    low, high = np.quantile(points, 0.02, axis=0), np.quantile(points, 0.98, axis=0)
    pad = (high - low).max() * 0.25
    low, high = low - pad, high + pad
    step = (high - low).max() / grid
    axes = [np.arange(a, b, step) for a, b in zip(low, high)]
    cells = np.stack(np.meshgrid(*axes, indexing="ij"), -1)
    share, seen = subject_share(cells.reshape(-1, 3), views, cameras, masks)
    # 允许少数画面抠图有误。
    solid = ((share > 0.9) & (seen >= max(3, len(masks) * 0.4))).reshape(cells.shape[:3])
    padded = np.pad(solid, 1)
    buried = solid.copy()
    for axis in range(3):
        for shift in (-1, 1):
            buried &= np.roll(padded, shift, axis)[1:-1, 1:-1, 1:-1]
    shell = cells[solid & ~buried]
    if not len(shell):
        return 0
    used = [view for view in views if view.name in masks]
    centres = np.array([view.centre for view in used])
    middle = np.median(points, axis=0)
    # 从身体中心往外看，方向最接近的镜头最可能直接看到这个点。
    out, eye = shell - middle, centres - middle
    nearest = np.argmax((out / np.linalg.norm(out, axis=1, keepdims=True).clip(1e-9)) @ (eye / np.linalg.norm(eye, axis=1, keepdims=True)).T, axis=1)
    colours = np.zeros((len(shell), 3), int)
    for i in np.unique(nearest):
        view, chosen = used[i], nearest == i
        w, h, f, cx, cy = cameras[view.camera]
        p = shell[chosen] @ view.rotation.T + view.translation
        z = np.maximum(p[:, 2], 1e-6)
        image = load(view.name)
        x = np.clip((f * p[:, 0] / z + cx) * image.shape[1] / w, 0, image.shape[1] - 1).astype(int)
        y = np.clip((f * p[:, 1] / z + cy) * image.shape[0] / h, 0, image.shape[0] - 1).astype(int)
        colours[chosen] = image[y, x]
    path = model / "points3D.txt"
    rows = path.read_text()
    first = max((int(line.split(maxsplit=1)[0]) for line in rows.splitlines()), default=0) + 1
    path.write_text(rows + "".join(f"{first + i} {x:.6f} {y:.6f} {z:.6f} {r} {g} {b} 1\n" for i, ((x, y, z), (r, g, b)) in enumerate(zip(shell, colours))))
    return len(shell)


def upright(views: list[View], points: np.ndarray) -> np.ndarray:
    """求世界 → 身体坐标的旋转：x 朝头，y 朝上。

    手机基本不左右歪，所以每个画面的“右”方向都近似水平，与它们都垂直的就是重力方向。
    这样只绕了半圈、或者镜头往下压时也不会歪。
    """
    rights = np.array([view.rotation[0] for view in views])
    ups = -np.array([view.rotation[1] for view in views])
    up = np.linalg.svd(rights, full_matrices=False)[2][2]
    if up @ ups.mean(0) < 0:
        up = -up
    centred = points - np.median(points, axis=0)
    flat = centred - np.outer(centred @ up, up)
    forward = np.linalg.svd(flat, full_matrices=False)[2][0]
    forward -= (forward @ up) * up
    forward /= np.linalg.norm(forward)
    # 头在身体最高处：最高的一小部分点偏向哪边，哪边就是头。
    height, along = centred @ up, centred @ forward
    if along[height > np.quantile(height, 0.92)].mean() < np.median(along):
        forward = -forward
    return np.stack([forward, up, np.cross(forward, up)])


def coverage(views: list[View], points: np.ndarray, turn: np.ndarray) -> int:
    """镜头绕宠物转过的角度（度），用来提醒哪边没拍到。"""
    offsets = (np.array([view.centre for view in views]) - np.median(points, axis=0)) @ turn.T
    angles = np.sort(np.degrees(np.arctan2(offsets[:, 2], offsets[:, 0])))
    gaps = np.diff(np.append(angles, angles[0] + 360))
    # 每个画面本身覆盖约 20 度，小于它的间隔不算缺口。
    return int(round(360 - gaps[gaps > 20].sum())) if len(angles) > 1 else 0


TYPES = {"float": "<f4", "double": "<f8", "uchar": "u1", "uint8": "u1", "int": "<i4", "uint": "<u4"}


def read_ply(path: Path) -> np.ndarray:
    with path.open("rb") as file:
        fields, count, vertex = [], 0, False
        while True:
            line = file.readline()
            if not line:
                raise ValueError("PLY 文件头不完整")
            cells = line.decode("ascii", "replace").split()
            if cells[:1] == ["format"] and cells[1] != "binary_little_endian":
                raise ValueError("只支持二进制 PLY")
            if cells[:1] == ["element"]:
                vertex = cells[1] == "vertex"
                count = int(cells[2]) if vertex else count
            elif cells[:1] == ["property"] and vertex:
                fields.append((cells[2], TYPES[cells[1]]))
            elif cells == ["end_header"]:
                return np.fromfile(file, np.dtype(fields), count)


def write_ply(path: Path, data: np.ndarray) -> None:
    names = {"<f4": "float", "<f8": "double", "|u1": "uchar", "<i4": "int", "<u4": "uint"}
    header = "ply\nformat binary_little_endian 1.0\nelement vertex %d\n" % len(data)
    header += "".join(f"property {names[data.dtype[name].str]} {name}\n" for name in data.dtype.names) + "end_header\n"
    with path.open("wb") as file:
        file.write(header.encode())
        data.tofile(file)
