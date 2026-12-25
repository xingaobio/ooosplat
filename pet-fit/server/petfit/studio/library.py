"""档案的读写：校验输入，拼出界面要的数据，准备修正用的样本。"""
from __future__ import annotations

import json
import re
import time
from datetime import date
from typing import Any

from ..pipeline import UserError
from .calibrate import Fit, Sample, describe, evaluate, train, ENOUGH_PETS, MIN_PETS
from .db import Database, new_id
from .measure import estimates, mean, outer_sizes, warnings
from .names import COATS, DIMENSIONS, SEXES, SPECIES

TEXTS = {"code": 60, "breed": 60, "notes": 2000}


def day(value: Any, label: str, empty: bool = False) -> str:
    text = str(value or "").strip().replace("/", "-").replace(".", "-")
    if not text and empty:
        return ""
    found = re.fullmatch(r"(\d{4})-(\d{1,2})-(\d{1,2})", text)
    try:
        when = date(*map(int, found.groups())) if found else None
    except ValueError:
        when = None
    if not when or not date(1990, 1, 1) <= when <= date(2100, 1, 1):
        raise UserError(f"{label}“{text}”不对，请写成 2026-01-31 这样。")
    return when.isoformat()


def number(value: Any, label: str, low: float, high: float, unit: str) -> float:
    try:
        out = float(value)
    except (TypeError, ValueError):
        raise UserError(f"{label}“{value}”不是数字。") from None
    if not low <= out <= high:
        raise UserError(f"{label} {out:g} {unit}不在合理范围（{low:g} 到 {high:g}），请检查是否填错。")
    return out


def clean_pet(values: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for name, value in values.items():
        if name in TEXTS:
            out[name] = str(value or "").strip()
            if len(out[name]) > TEXTS[name]:
                raise UserError(f"文字太长，最多 {TEXTS[name]} 个字。")
        elif name == "birth":
            out[name] = day(value, "出生日期", empty=True)
        else:
            choices = {"species": SPECIES, "sex": SEXES, "coat": COATS}.get(name)
            if choices is None or value not in choices:
                raise UserError(f"“{value}”不是可选的值。")
            out[name] = value
    if out.get("code") == "":
        raise UserError("请填写编号或名字。")
    return out


def clean_record(values: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for name, value in values.items():
        if name == "date":
            out[name] = day(value, "日期")
        elif name == "weight":
            out[name] = None if value in (None, "") else number(value, "体重", 0.2, 120, "公斤")
        elif name == "include":
            out[name] = int(bool(value))
        elif name == "notes":
            out[name] = str(value or "").strip()[: TEXTS["notes"]]
        else:
            raise UserError(f"不认识的字段 {name}")
    return out


def clean_measurements(values: dict[str, Any]) -> dict[str, list[float]]:
    out = {}
    for name, numbers in values.items():
        if name not in DIMENSIONS or not isinstance(numbers, list) or len(numbers) > 10:
            raise UserError("尺寸格式不对。")
        dimension = DIMENSIONS[name]
        out[name] = [number(value, dimension.label, dimension.low, dimension.high, "厘米") for value in numbers]
    return out


class Library:
    def __init__(self, db: Database):
        self.db = db

    # 档案 -----------------------------------------------------------------
    def create_pet(self, values: dict[str, Any], when: str | None = None) -> str:
        clean = clean_pet({"species": "dog", "coat": "short", **values})
        if "code" not in clean:
            raise UserError("请填写编号或名字。")
        pet, now = new_id(), time.time()
        with self.db.transaction():
            if self.db.one("SELECT id FROM pets WHERE code=?", clean["code"]):
                raise UserError(f"“{clean['code']}”已经有了，请换一个编号。")
            self.db.insert("pets", id=pet, created=now, updated=now, **clean)
            self.create_record(pet, {"date": when or date.today().isoformat()})
        return pet

    def change_pet(self, pet: str, values: dict[str, Any]) -> None:
        clean = clean_pet(values)
        with self.db.transaction():
            if "code" in clean and self.db.one("SELECT id FROM pets WHERE code=? AND id<>?", clean["code"], pet):
                raise UserError(f"“{clean['code']}”已经有了，请换一个编号。")
            self.db.change("pets", pet, updated=time.time(), **clean)

    def create_record(self, pet: str, values: dict[str, Any]) -> str:
        record = new_id()
        self.db.insert("records", id=record, pet=pet, created=time.time(), **clean_record({"date": date.today().isoformat(), **values}))
        return record

    # 读取 -----------------------------------------------------------------
    def fit(self) -> tuple[Fit, dict | None]:
        row = self.db.one("SELECT * FROM calibrations WHERE active=1")
        return (Fit.from_json(json.loads(row["fit"])), row) if row else (Fit.default(), None)

    def pets(self) -> list[dict[str, Any]]:
        counts = {row["pet"]: row for row in self.db.all("""SELECT pet, SUM(kind='photo') photos, SUM(kind='video') videos, MIN(media.id) media
            FROM records LEFT JOIN media ON media.record=records.id GROUP BY pet""")}
        tapes = {row["pet"]: row["n"] for row in self.db.all("SELECT pet, COUNT(DISTINCT name) n FROM records JOIN measurements ON measurements.record=records.id GROUP BY pet")}
        checks = {row["pet"] for row in self.db.all("""SELECT DISTINCT pet FROM records JOIN runs ON runs.record=records.id
            WHERE json_extract(result, '$.raw') IS NOT NULL AND runs.kind='side' AND json_extract(result, '$.checked') IS NULL""")}
        states: dict[str, set[str]] = {}
        for row in self.db.all("SELECT DISTINCT pet, state, runs.kind, json_extract(result, '$.raw') IS NOT NULL measured FROM records JOIN runs ON runs.record=records.id"):
            states.setdefault(row["pet"], set()).add("measured" if row["measured"] else f"{row['state']}-{row['kind']}")
        out = []
        for pet in self.db.all("SELECT * FROM pets ORDER BY updated DESC, code"):
            count, seen = counts.get(pet["id"], {}), states.get(pet["id"], set())
            out.append({**pet, "photos": count.get("photos") or 0, "videos": count.get("videos") or 0, "cover": count.get("media"), "taped": tapes.get(pet["id"], 0),
                        "busy": bool(seen & {"running-side", "running-scan", "queued-side"}), "waiting": "queued-scan" in seen, "failed": bool(seen & {"failed-side", "failed-scan"}), "measured": "measured" in seen, "unchecked": pet["id"] in checks})
        return out

    def pet(self, id: str) -> dict[str, Any] | None:
        pet = self.db.one("SELECT * FROM pets WHERE id=?", id)
        if pet:
            fit, _ = self.fit()
            pet["records"] = [self.record(row, pet, fit) for row in self.db.all("SELECT * FROM records WHERE pet=? ORDER BY date DESC, created DESC", id)]
        return pet

    def record(self, row: dict, pet: dict, fit: Fit) -> dict[str, Any]:
        tape, runs = self.db.measurements(row["id"]), self.db.runs(row["id"])
        media = self.db.all("SELECT id, kind, name, bytes, points, created FROM media WHERE record=? ORDER BY created", row["id"])
        for item in media:
            item["points"] = json.loads(item["points"]) if item["points"] else None
        found = estimates(runs, tape, pet["species"], pet["coat"], fit)
        return {**row, "include": bool(row["include"]), "measurements": tape, "media": media, "runs": runs, "estimates": found, "warnings": warnings(tape, found)}

    # 修正 -----------------------------------------------------------------
    def samples(self) -> list[Sample]:
        out = []
        runs: dict[str, list[dict]] = {}
        for run in self.db.runs():
            runs.setdefault(run["record"], []).append(run)
        for row in self.db.all("SELECT records.id, pets.id pet, code, species, coat FROM records JOIN pets ON pets.id=records.pet WHERE include=1 ORDER BY code, date"):
            tape = self.db.measurements(row["id"])
            outer, _ = outer_sizes(runs.get(row["id"], []), tape, checked=True)
            for method, dims in outer.items():
                for name, value in dims.items():
                    if name in tape:
                        out.append(Sample(row["pet"], row["code"], row["id"], row["species"], row["coat"], method, name, value, mean(tape[name])))
        return out

    def calibration(self) -> dict[str, Any]:
        samples, (fit, row) = self.samples(), self.fit()
        report = json.loads(row["report"]) if row else {}
        used = set(report.get("used", []))
        now = evaluate(samples, fit, used if row else set())
        if not row:
            now["percent"]["fresh"] = None
        versions = self.db.all("SELECT id, active, created, report FROM calibrations ORDER BY id DESC")
        for version in versions:
            details = json.loads(version.pop("report"))
            version.update(active=bool(version["active"]), pets=details["pets"], count=details["count"], percent=details["percent"])
        return {**now, "enough": now["pets"] >= ENOUGH_PETS, "allowed": now["pets"] >= MIN_PETS, "least": MIN_PETS, "recommended": ENOUGH_PETS,
                "newPets": len({s.pet for s in samples} - used), "active": row["id"] if row else None, "versions": versions, "parameters": describe(train(samples) if samples else fit)}

    def adopt(self) -> int:
        """用现在的全部数据算一版新的修正，并启用。"""
        samples = self.samples()
        pets = {s.pet for s in samples}
        if len(pets) < MIN_PETS:
            raise UserError(f"至少要 {MIN_PETS} 只既确认过标点（或做好 3D 重建）、又有软尺尺寸的猫狗，现在有 {len(pets)} 只。")
        report = evaluate(samples, Fit.default(), set())
        kept = {"used": sorted(pets), "pets": report["pets"], "count": report["count"], "percent": {k: report["percent"][k] for k in ("plain", "retrained")}}
        with self.db.transaction():
            self.db.all("UPDATE calibrations SET active=0")
            self.db.insert("calibrations", active=1, fit=json.dumps(train(samples).to_json()), report=json.dumps(kept), created=time.time())
            return self.db.one("SELECT MAX(id) id FROM calibrations")["id"]

    def activate(self, version: int) -> None:
        """0 表示回到初始经验值。"""
        with self.db.transaction():
            if version and not self.db.one("SELECT id FROM calibrations WHERE id=?", version):
                raise UserError("找不到这个版本。")
            self.db.all("UPDATE calibrations SET active=(id=?)", version)
