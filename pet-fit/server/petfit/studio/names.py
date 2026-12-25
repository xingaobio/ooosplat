"""部位、物种和毛发类型。界面和表格都用这里的名字。"""
from __future__ import annotations

import math
from dataclasses import dataclass


@dataclass(frozen=True)
class Dimension:
    label: str
    low: float
    high: float
    # 毛的蓬松厚度对这个部位的放大倍数：围度 2π，直径 2，长度 0。
    loft: float
    # 能不能从照片或扫描估算。不能的只作为实测资料保存。
    estimated: bool = True
    hint: str = ""


DIMENSIONS: dict[str, Dimension] = {
    "back": Dimension("背长", 8, 120, 0, hint="颈根到尾根，沿背部"),
    "chest": Dimension("胸围", 12, 160, 2 * math.pi, hint="前腿后方最粗处，贴身不勒"),
    "neck": Dimension("颈围", 8, 110, 2 * math.pi, hint="脖子最细处"),
    "waist": Dimension("腰围", 10, 150, 2 * math.pi, hint="肚子最细处，后腿之前"),
    "height": Dimension("肩高", 8, 120, 0, hint="地面到颈根"),
    "depth": Dimension("胸深", 3, 60, 2, hint="背到胸底的垂直高度"),
    "width": Dimension("胸宽", 3, 50, 2, hint="左右最宽处"),
    "leg": Dimension("前腿围", 3, 60, 0, estimated=False, hint="前腿根部"),
    "head": Dimension("头围", 8, 100, 0, estimated=False, hint="耳前最粗处"),
}
SPECIES = {"dog": "狗", "cat": "猫"}
SEXES = {"": "未填", "male": "公", "female": "母"}
# 蓬松厚度的初始估计和一个标准差（厘米），与 core/coat.ts 的 COATS 相同，由测试保证。
COATS = {"short": ("短毛", 0.3, 0.15), "double": ("双层毛", 1.6, 0.6), "long": ("长毛", 2.8, 1.1), "curly": ("卷毛", 2.0, 0.9)}
METHODS = {"photo": "照片", "scan": "3D 扫描"}
CARD_CM = 8.56
