"""表格导入导出，以及给以后训练用的整包导出。"""
from __future__ import annotations

import csv
import io
import json
import re
import zipfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

from ..pipeline import UserError
from . import references
from .db import Database
from .files import Files
from .library import Library, clean_measurements, clean_pet, clean_record, day
from .names import COATS, DIMENSIONS, METHODS, SEXES, SPECIES

PET = {"编号": "code", "物种": "species", "品种": "breed", "性别": "sex", "出生日期": "birth", "毛型": "coat"}
RECORD = {"日期": "date", "体重(公斤)": "weight", "备注": "notes"}
SIZES = {f"{d.label}(厘米)": name for name, d in DIMENSIONS.items()}
CHOICES = {"species": {v: k for k, v in SPECIES.items()}, "sex": {v: k for k, v in SEXES.items()} | {"": ""}, "coat": {v[0]: k for k, v in COATS.items()}}
HEADER = [*PET, *RECORD, *SIZES]


def template() -> str:
    return write([HEADER, ["示例-删掉这行", "狗", "柴犬", "母", "2023-05-01", "双层毛", "2026-01-31", "9.5", "", "38", "54 54.5", "35", "43", "39", "", "", "", ""]])


def write(rows: list[list[Any]]) -> str:
    out = io.StringIO()
    csv.writer(out).writerows([[safe(cell) for cell in row] for row in rows])
    # 带 BOM，Excel 打开中文才不会乱码。
    return "\ufeff" + out.getvalue()


def safe(cell: Any) -> Any:
    """避免表格软件把内容当公式执行。"""
    return f"'{cell}" if isinstance(cell, str) and cell[:1] in ("=", "+", "-", "@", "\t", "\r") else cell


def read(data: bytes) -> list[dict[str, str]]:
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            text = data.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    else:
        raise UserError("读不了这个文件，请另存为 CSV（UTF-8）。")
    rows = list(csv.DictReader(io.StringIO(text, newline="")))
    if not rows or "编号" not in rows[0]:
        raise UserError("第一行要有表头，而且必须有“编号”。请从模板开始填。")
    unknown = [name for name in rows[0] if name and name.strip() not in HEADER]
    if unknown:
        raise UserError("不认识的列：" + "、".join(unknown) + "。请使用模板里的列名。")
    return [{(name or "").strip(): (value or "").strip() if isinstance(value, str) else "" for name, value in row.items()} for row in rows]


def import_csv(library: Library, data: bytes, measure_again: Callable[[str], None]) -> dict[str, int]:
    """整份成功或整份不导入。编号相同的更新档案，同一天的更新那条记录，空格子不改动已有内容。物种变了的重新量。"""
    changed: set[str] = set()
    db, problems, count = library.db, [], {"pets": 0, "records": 0, "updated": 0}
    with db.transaction():
        for line, row in enumerate(read(data), start=2):
            if not any(row.values()) or row["编号"].startswith("示例-"):
                continue
            try:
                pet_values = {}
                for label, name in PET.items():
                    value = row.get(label, "").removeprefix("'")
                    if value and name in CHOICES:
                        if value not in CHOICES[name]:
                            raise UserError(f"{label}“{value}”不对，可以填：{'、'.join(k for k in CHOICES[name] if k)}。")
                        value = CHOICES[name][value]
                    if value:
                        pet_values[name] = value
                if "code" not in pet_values:
                    raise UserError("缺少编号。")
                when = day(row["日期"], "日期") if row.get("日期") else None
                sizes = clean_measurements({SIZES[label]: re.split(r"[\s,，、/;；]+", row[label]) for label in SIZES if row.get(label)})
                extra = clean_record({RECORD[label]: row[label].removeprefix("'") for label in RECORD if row.get(label) and label != "日期"})
                found = db.one("SELECT id, species FROM pets WHERE code=?", pet_values["code"])
                if found:
                    library.change_pet(found["id"], pet_values)
                    pet = found["id"]
                    if pet_values.get("species", found["species"]) != found["species"]:
                        changed.add(pet)
                    count["updated"] += 1
                else:
                    # 没填的物种和毛型，等有了照片自动判断。
                    pet = library.create_pet(pet_values, when)
                    count["pets"] += 1
                record = db.one("SELECT id FROM records WHERE pet=? AND date=? ORDER BY created LIMIT 1", pet, when) if when else db.one("SELECT id FROM records WHERE pet=? ORDER BY date DESC, created DESC LIMIT 1", pet)
                id = record["id"] if record else library.create_record(pet, {"date": when} if when else {})
                db.change("records", id, **extra)
                db.set_measurements(id, sizes)
                count["records"] += 1
            except UserError as error:
                problems.append(f"第 {line} 行：{error}")
        if problems:
            raise UserError("没有导入。" + " ".join(problems[:8]) + (f" 还有 {len(problems) - 8} 处问题。" if len(problems) > 8 else ""))
    for pet in changed:
        measure_again(pet)
    return count


def export_rows(library: Library, details: bool) -> list[list[Any]]:
    """不带 details 时与导入模板的列相同，改完可以直接导回来。"""
    # 体重只用来估胸围。
    estimated = [(m, name) for m in METHODS for name, d in DIMENSIONS.items() if (name == "chest" if m == "weight" else d.estimated)] if details else []
    extra = [f"{DIMENSIONS[name].label}估算({METHODS[m]})" for m, name in estimated]
    rows: list[list[Any]] = [HEADER + extra]
    flat = lambda values: " ".join(f"{v:g}" for v in values)
    for item in reversed(library.pets()):
        pet = library.pet(item["id"])
        for record in reversed(pet["records"]):
            row = [pet["code"], SPECIES[pet["species"]], pet["breed"], SEXES[pet["sex"]] if pet["sex"] else "", pet["birth"], COATS[pet["coat"]][0], record["date"], "" if record["weight"] is None else f"{record['weight']:g}", record["notes"]]
            row += [flat(record["measurements"].get(name, [])) for name in DIMENSIONS]
            if details:
                found = record["estimates"]["methods"]
                row += [found.get(name, {}).get(m, {}).get("value", "") for m, name in estimated]
            rows.append(row)
    return rows


def export_zip(library: Library, files: Files, path: Path) -> None:
    """去掉定位信息的图片、蒙版、标点、模型和表格，以及参考数据的尺寸和链接。原始照片和视频不放进去。"""
    with zipfile.ZipFile(path, "w", zipfile.ZIP_STORED) as archive:
        archive.writestr("measurements.csv", write(export_rows(library, True)), zipfile.ZIP_DEFLATED)
        archive.writestr("references.csv", write(references.export_rows(library.db)), zipfile.ZIP_DEFLATED)
        pets = [library.pet(item["id"]) for item in library.pets()]
        archive.writestr("data.json", json.dumps({"pets": pets, "calibration": library.fit()[0].to_json()}, ensure_ascii=False, indent=1), zipfile.ZIP_DEFLATED)
        for pet in pets:
            for record in pet["records"]:
                for folder, names in [*((m["id"], ("image.jpg", "mask.png")) for m in record["media"]), *((r["id"], ("model.sog", "model.ply")) for r in record["runs"] if r["kind"] == "scan")]:
                    for name in names:
                        file = files.derived(folder) / name
                        if file.exists():
                            archive.write(file, f"files/{folder}/{name}")
