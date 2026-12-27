"""数据平台的数据库。SQLite 单文件，和素材放在同一个文件夹里，整个文件夹拷走就是完整备份。

档案 pets → 采集记录 records（同一只在不同日期量的分开存）→ 实测 measurements、素材 media → 处理 runs。
处理结果只存没有厘米的原始比例，厘米数在读取时才按软尺和当前修正版本换算，
所以补录尺寸或更换修正版本后不用重新处理素材。
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

SCHEMA = """
CREATE TABLE pets (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE COLLATE NOCASE, species TEXT NOT NULL, breed TEXT NOT NULL DEFAULT '',
  sex TEXT NOT NULL DEFAULT '', birth TEXT NOT NULL DEFAULT '', coat TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
  created REAL NOT NULL, updated REAL NOT NULL);
CREATE TABLE records (
  id TEXT PRIMARY KEY, pet TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE, date TEXT NOT NULL, weight REAL,
  notes TEXT NOT NULL DEFAULT '', include INTEGER NOT NULL DEFAULT 1, created REAL NOT NULL);
CREATE INDEX records_pet ON records(pet);
CREATE TABLE measurements (
  id INTEGER PRIMARY KEY, record TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE, name TEXT NOT NULL, value REAL NOT NULL, created REAL NOT NULL);
CREATE INDEX measurements_record ON measurements(record);
CREATE TABLE media (
  id TEXT PRIMARY KEY, record TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE, kind TEXT NOT NULL, name TEXT NOT NULL, suffix TEXT NOT NULL,
  sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, points TEXT, created REAL NOT NULL, UNIQUE(record, sha256));
CREATE TABLE runs (
  id TEXT PRIMARY KEY, record TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE, media TEXT REFERENCES media(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, state TEXT NOT NULL, stage TEXT NOT NULL DEFAULT '', progress REAL NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL DEFAULT '{}', created REAL NOT NULL, finished REAL);
CREATE INDEX runs_record ON runs(record);
CREATE INDEX runs_state ON runs(state, kind);
CREATE TABLE calibrations (id INTEGER PRIMARY KEY, active INTEGER NOT NULL DEFAULT 0, fit TEXT NOT NULL, report TEXT NOT NULL, created REAL NOT NULL);
"""
# 第 2 版加入网上收集的参考数据。
REFS = """
CREATE TABLE refs (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, species TEXT NOT NULL, breed TEXT NOT NULL, name TEXT NOT NULL, pose TEXT NOT NULL,
  maker TEXT NOT NULL, page TEXT NOT NULL, image TEXT NOT NULL, sizes TEXT NOT NULL, points TEXT NOT NULL, note TEXT NOT NULL);
"""
# 第 3 版：自动判断物种、品种和毛型。auto 是还可以由平台自动填的字段，人改过的就不再动。
AUTO = """
ALTER TABLE pets ADD COLUMN guess TEXT NOT NULL DEFAULT '{}';
ALTER TABLE pets ADD COLUMN auto TEXT NOT NULL DEFAULT '[]';
ALTER TABLE records ADD COLUMN fur TEXT NOT NULL DEFAULT 'normal';
CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
"""
# 第 4 版：照片是正侧面 side 还是从背上往下拍的 top，空的由平台判断。
VIEW = """
ALTER TABLE media ADD COLUMN view TEXT NOT NULL DEFAULT '';
UPDATE media SET view='side' WHERE points IS NOT NULL;
"""
STEPS = (SCHEMA, REFS, AUTO, VIEW)
VERSION = len(STEPS)


def new_id() -> str:
    return uuid.uuid4().hex


class InUse(RuntimeError):
    pass


def hold(folder: Path) -> sqlite3.Connection:
    """占住数据文件夹，直到关闭或程序退出。借用 SQLite 的文件锁，各系统都能用，程序崩溃也会自动放开。"""
    folder.mkdir(parents=True, exist_ok=True)
    held = sqlite3.connect(folder / "in-use", timeout=0, check_same_thread=False, isolation_level=None)
    try:
        held.execute("BEGIN EXCLUSIVE")
    except sqlite3.OperationalError as error:
        held.close()
        if "locked" not in str(error):
            raise
        raise InUse("平台已经打开了。") from None
    return held


class Database:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA foreign_keys=ON")
        self._db.execute("PRAGMA journal_mode=WAL")
        version = self._db.execute("PRAGMA user_version").fetchone()[0]
        if version > VERSION:
            raise RuntimeError("数据库是用更新版本的平台创建的，请先更新代码。")
        if version < VERSION:
            self._db.executescript(f"BEGIN;{''.join(STEPS[version:])}PRAGMA user_version={VERSION};COMMIT;")
        # 上次运行到一半的从头再来。
        self._db.execute("UPDATE runs SET state='queued', stage='', progress=0 WHERE state='running'")

    def close(self) -> None:
        with self._lock:
            self._db.close()

    @contextmanager
    def transaction(self) -> Iterator[None]:
        with self._lock:
            if self._db.in_transaction:
                yield
                return
            self._db.execute("BEGIN IMMEDIATE")
            try:
                yield
            except BaseException:
                self._db.execute("ROLLBACK")
                raise
            self._db.execute("COMMIT")

    def all(self, sql: str, *args: Any) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(row) for row in self._db.execute(sql, args).fetchall()]

    def one(self, sql: str, *args: Any) -> dict[str, Any] | None:
        rows = self.all(sql, *args)
        return rows[0] if rows else None

    def insert(self, table: str, **values: Any) -> None:
        self.all(f"INSERT INTO {table} ({','.join(values)}) VALUES ({','.join('?' * len(values))})", *values.values())

    def change(self, table: str, id: str, **values: Any) -> None:
        if values:
            self.all(f"UPDATE {table} SET {','.join(f'{name}=?' for name in values)} WHERE id=?", *values.values(), id)

    # 实测 -----------------------------------------------------------------
    def set_measurements(self, record: str, values: dict[str, list[float]]) -> None:
        """整项替换。同一部位可以量几次，分别存。"""
        with self.transaction():
            for name, numbers in values.items():
                self.all("DELETE FROM measurements WHERE record=? AND name=?", record, name)
                for value in numbers:
                    self.insert("measurements", record=record, name=name, value=value, created=time.time())

    def measurements(self, record: str) -> dict[str, list[float]]:
        out: dict[str, list[float]] = {}
        for row in self.all("SELECT name, value FROM measurements WHERE record=? ORDER BY id", record):
            out.setdefault(row["name"], []).append(row["value"])
        return out

    # 处理任务 -------------------------------------------------------------
    def queue(self, record: str, kind: str, media: str | None) -> str:
        run = new_id()
        self.insert("runs", id=run, record=record, media=media, kind=kind, state="queued", created=time.time())
        return run

    def take(self, kind: str) -> dict[str, Any] | None:
        return self.one("UPDATE runs SET state='running' WHERE id=(SELECT id FROM runs WHERE state='queued' AND kind=? ORDER BY created LIMIT 1) RETURNING *", kind)

    def report(self, run: str, stage: str, progress: float) -> None:
        self.all("UPDATE runs SET stage=?, progress=? WHERE id=? AND state='running'", stage, round(progress, 3), run)

    def finish(self, run: str, state: str, error: str = "", result: dict | None = None) -> None:
        self.all("UPDATE runs SET state=?, error=?, result=?, progress=1, finished=? WHERE id=? AND state='running'", state, error, json.dumps(result or {}, ensure_ascii=False), time.time(), run)

    def runs(self, record: str | None = None) -> list[dict[str, Any]]:
        rows = self.all("SELECT * FROM runs ORDER BY created") if record is None else self.all("SELECT * FROM runs WHERE record=? ORDER BY created", record)
        for row in rows:
            row["result"] = json.loads(row["result"])
        return rows
