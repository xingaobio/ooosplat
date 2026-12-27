"""从背上往下拍的照片：量胸宽占背长的几分之几。

侧面照看不见胸宽，只能按体型猜。俯拍照能直接量出来。胸宽和背长在同一张照片里、离镜头差不多远，
所以只取两者的比例，不需要在俯拍照里放标记，真实大小仍由侧面照决定。
"""
from __future__ import annotations

from typing import Any

import numpy as np

from .outline import EYES, NECK, NOSE, TAIL

POINTS = ("neckBase", "tailBase", "chestLeft", "chestRight")
Points = dict[str, dict[str, float]]
# 胸宽 ÷ 背长的合理范围。背长的细狗约 0.25。从身后或迎面拍的，背被压短，比例会超出。
WIDE = (0.2, 0.7)
# 软尺量胸围的地方，按颈根到尾根的比例。
CHEST = (0.15, 0.45)
# 从头往后，身体宽到胸宽的这么多，就算到了肩膀，也就是侧面照上的颈根。
SHOULDER = 0.88
# 自动认出俯拍照的条件，除 UNEVEN 外都除以背长。用渲染的俯拍图和公开照片定的，宁可漏掉也不认错，见 README。
UNEVEN = 1.4  # 躯干最宽处 ÷ 中间值。从侧面看，腿会让有的地方宽很多
BENT = 0.09  # 躯干中线偏离直线
AHEAD, SNOUT, ASIDE = 0.2, 0.05, 0.16  # 鼻子在颈根前、在眼睛前，以及偏离背线。迎面拍的，鼻子在眼睛和脖子之间
EYES_APART = 0.015  # 从侧面看，两只眼睛叠在一起


def share(points: Points) -> float:
    """标点 → 胸宽 ÷ 背长。只算垂直于背的那一部分，两个点没有对齐也不会变宽。"""
    neck, tail, left, right = (np.array([points[name]["x"], points[name]["y"]], float) for name in POINTS)
    back, across = neck - tail, left - right
    long = float(np.hypot(*back))
    return abs(float(back[0] * across[1] - back[1] * across[0])) / long**2 if long else 0.0


def slices(mask: np.ndarray, neck: np.ndarray, tail: np.ndarray, spots: np.ndarray) -> np.ndarray | None:
    """垂直于背一段一段地切，返回每一段左右两边离 neck–tail 连线多远。有一段切不到，或被画面切掉了，返回 None。"""
    long = float(np.hypot(*(neck - tail)))
    side = np.array([-(neck - tail)[1], (neck - tail)[0]]) / long
    steps, out = np.arange(-long, long, 0.5), []
    for t in spots:
        x, y = (np.round(neck[k] + (tail - neck)[k] * t + side[k] * steps).astype(int) for k in (0, 1))
        framed = (x >= 0) & (y >= 0) & (x < mask.shape[1]) & (y < mask.shape[0])
        inside = np.zeros(len(steps), bool)
        inside[framed] = mask[y[framed], x[framed]] > 0
        # 取离连线最近的那一截，旁边的腿和尾巴不算。
        if not inside.any():
            return None
        at = int(np.flatnonzero(inside)[np.argmin(np.abs(steps[inside]))])
        gaps = np.flatnonzero(~inside)
        low, high = gaps[gaps < at], gaps[gaps > at]
        if not len(low) or not len(high) or not framed[low[-1]] or not framed[high[0]]:
            return None
        out.append((steps[low[-1] + 1], steps[high[0] - 1]))
    return np.array(out)


def measure_top(mask: np.ndarray, joints: np.ndarray) -> Points | None:
    """已经知道是俯拍照：标出颈根、尾根和胸部两侧。量不出来返回 None。"""
    if joints[[NECK, TAIL], 2].min() < 0.4:
        return None
    marked = joints[[NECK, TAIL], :2].astype(float)
    neck, tail, spots = *marked, np.linspace(0.15, 0.85, 29)
    # 关节点模型没怎么见过俯拍照，会把脖子和尾根标到身体的一侧，所以用轮廓的中线拉回来。
    for _ in range(3):
        long = float(np.hypot(*(neck - tail)))
        if long < 40 or (cuts := slices(mask, neck, tail, spots)) is None:
            return None
        side = np.array([-(neck - tail)[1], (neck - tail)[0]]) / long
        slope, start = np.polyfit(spots, cuts.mean(1), 1)
        start, end = neck + side * start, tail + side * (start + slope)
        along = (end - start) / np.hypot(*(end - start))
        neck, tail = start + np.outer((marked - start) @ along, along)
    # 脖子的关节点偏前，常在耳朵后面。侧面照的颈根在肩膀前缘，两边要一致，比例才对得上。
    front, usual = np.linspace(0, 0.35, 36), np.median(np.diff(cuts[spots < CHEST[1]], axis=1))
    if (cuts := slices(mask, neck, tail, front)) is not None and len(thin := np.flatnonzero(np.diff(cuts, axis=1)[:, 0] < SHOULDER * usual)):
        neck = neck + (tail - neck) * front[thin[-1]]
    spots = np.linspace(*CHEST, 25)
    if (cuts := slices(mask, neck, tail, spots)) is None:
        return None
    # 取中间宽的一段，前腿、毛和胸背带只影响少数几段。
    at = int(np.argsort(cuts[:, 1] - cuts[:, 0])[len(spots) // 2])
    side, middle = np.array([-(neck - tail)[1], (neck - tail)[0]]) / np.hypot(*(neck - tail)), neck + (tail - neck) * spots[at]
    points = {name: {"x": round(float(p[0]), 1), "y": round(float(p[1]), 1)} for name, p in zip(POINTS, (neck, tail, middle + side * cuts[at, 0], middle + side * cuts[at, 1]))}
    return points if WIDE[0] <= share(points) <= WIDE[1] else None


def find_top(mask: np.ndarray, joints: np.ndarray) -> Points | None:
    """不知道是不是俯拍照：看起来是从正上方拍的才标点，没把握时返回 None。"""
    points = measure_top(mask, joints) if joints[NOSE, 2] >= 0.4 else None
    if not points:
        return None
    neck, tail = (np.array([points[name]["x"], points[name]["y"]]) for name in POINTS[:2])
    long = float(np.hypot(*(neck - tail)))
    along = (neck - tail) / long
    side = np.array([-along[1], along[0]])
    if (cuts := slices(mask, neck, tail, np.linspace(0.05, 0.95, 40))) is None:
        return None
    # 和鼻子比前后时用原来的脖子关节点，它紧挨着头。
    width, throat, nose, eyes = cuts[:, 1] - cuts[:, 0], joints[NECK, :2], joints[NOSE, :2], joints[EYES, :2]
    straight = width.max() < UNEVEN * np.median(width) and np.abs(cuts.mean(1)).max() < BENT * long
    face = (nose - throat) @ along > AHEAD * long and (nose - eyes.mean(0)) @ along > SNOUT * long and abs((nose - neck) @ side) < ASIDE * long
    return points if straight and face and abs((eyes[0] - eyes[1]) @ side) > EYES_APART * long else None


def measured(points: Points) -> dict[str, Any]:
    return {"view": "top", "share": round(share(points), 4)}
