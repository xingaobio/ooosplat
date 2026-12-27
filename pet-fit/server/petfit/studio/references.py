"""参考数据：网上公开的猫狗模特、玩偶和真实猫狗的尺寸。

只用来对照，和用户自己的档案分开存，不参与修正。图片版权属于原网站，
仓库里只有链接，用户点了下载才存到自己电脑上。
"""
from __future__ import annotations

import csv
import json
import urllib.request
from pathlib import Path
from typing import Any

from ..config import REPO
from ..pipeline import UserError
from .db import Database
from .files import Files, open_photo

CATALOGUE = REPO / "pet-fit/reference/catalogue.csv"
KINDS = {"mannequin": "服装模特", "plush": "仿真玩偶", "live": "真实猫狗"}
TEXT = ("id", "kind", "species", "breed", "name", "pose", "maker", "page", "image", "note")
# height 是连头的总高，withers 才是肩高。
SIZES = {"neck": "颈围", "chest": "胸围", "back": "背长", "waist": "腰围", "head": "头围", "withers": "肩高", "length": "总长", "width": "总宽", "height": "总高", "weight": "体重"}
MAX_BYTES, EDGE = 15_000_000, 1000


def read_catalogue(path: Path = CATALOGUE) -> list[dict[str, Any]]:
    with path.open(encoding="utf-8", newline="") as file:
        rows = list(csv.DictReader(file))
    return [{name: row[name] for name in TEXT} | {
        "sizes": {name: float(row[name]) for name in SIZES if row[name]},
        # 坐标除以图片宽度，横竖同一单位。
        "points": {name: dict(zip("xy", map(float, xy.split(",")))) if "," in xy else float(xy) for name, xy in (part.split(":") for part in row["points"].split())} or None,
    } for row in rows]


def sync(db: Database, path: Path = CATALOGUE) -> None:
    """以仓库里的目录为准，每次启动重新写入。"""
    rows = read_catalogue(path)
    with db.transaction():
        db.all("DELETE FROM refs")
        for row in rows:
            db.insert("refs", **{**row, "sizes": json.dumps(row["sizes"]), "points": json.dumps(row["points"])})


def picture(files: Files, id: str) -> Path:
    return files.root / "references" / f"{id}.jpg"


def listing(db: Database, files: Files) -> list[dict[str, Any]]:
    return [{**row, "sizes": json.loads(row["sizes"]), "points": json.loads(row["points"]), "saved": picture(files, row["id"]).exists()} for row in db.all("SELECT * FROM refs ORDER BY rowid")]


class SecureOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not newurl.startswith("https://"):
            raise OSError("跳转到了不安全的地址")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.build_opener(SecureOnly).open(request, timeout=40) as response:
        data = response.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise OSError("图片太大")
    return data


def save_picture(files: Files, row: dict[str, Any]) -> None:
    """地址只来自目录，网页不能指定。"""
    target = picture(files, row["id"])
    if target.exists():
        return
    if not row["image"].startswith("https://"):
        raise UserError("这一条没有图片。")
    part = files.temporary(f"reference-{row['id']}")
    try:
        part.write_bytes(fetch(row["image"]))
        image = open_photo(part)
        image.thumbnail((EDGE, EDGE))
        image.save(part, "JPEG", quality=88)
        target.parent.mkdir(exist_ok=True)
        part.replace(target)
    except OSError as error:
        raise UserError("图片下载失败，可能是对方网站暂时打不开。") from error
    finally:
        part.unlink(missing_ok=True)


def export_rows(db: Database) -> list[list[Any]]:
    header = ["编号", "类别", "物种", "品种", "名称", "姿势", "来源", *(f"{label}({'公斤' if name == 'weight' else '厘米'})" for name, label in SIZES.items()), "网页", "图片", "备注"]
    rows = [header]
    for row in db.all("SELECT * FROM refs ORDER BY rowid"):
        sizes = json.loads(row["sizes"])
        rows.append([row["id"], KINDS[row["kind"]], {"dog": "狗", "cat": "猫"}[row["species"]], row["breed"], row["name"], row["pose"], row["maker"], *(f"{sizes[name]:g}" if name in sizes else "" for name in SIZES), row["page"], row["image"], row["note"]])
    return rows
