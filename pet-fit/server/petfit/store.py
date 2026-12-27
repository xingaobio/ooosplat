"""任务记录。SQLite 单文件，服务重启后排队的任务继续执行。"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any

SCHEMA = """CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, state TEXT NOT NULL, stage TEXT NOT NULL DEFAULT '', progress REAL NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '', result TEXT NOT NULL DEFAULT '{}', created REAL NOT NULL, updated REAL NOT NULL)"""

# uploading → queued → running → done | failed | cancelled
ACTIVE = ("uploading", "queued", "running")


class Store:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._db.row_factory = sqlite3.Row
        self._db.execute(SCHEMA)
        # 上次运行到一半的任务从头再来。
        self._db.execute("UPDATE jobs SET state='queued', stage='', progress=0 WHERE state='running'")

    def _run(self, sql: str, args: tuple = ()) -> list[sqlite3.Row]:
        with self._lock:
            return self._db.execute(sql, args).fetchall()

    def create(self) -> str:
        job, now = uuid.uuid4().hex, time.time()
        self._run("INSERT INTO jobs (id, state, created, updated) VALUES (?, 'uploading', ?, ?)", (job, now, now))
        return job

    def get(self, job: str) -> dict[str, Any] | None:
        rows = self._run("SELECT * FROM jobs WHERE id=?", (job,))
        if not rows:
            return None
        out = dict(rows[0])
        out["result"] = json.loads(out["result"])
        if out["state"] == "queued":
            out["ahead"] = self._run("SELECT COUNT(*) n FROM jobs WHERE state='running' OR (state='queued' AND created < ?)", (out["created"],))[0]["n"]
        return out

    def move(self, job: str, to: str, *allowed: str, error: str = "", result: dict | None = None) -> bool:
        """只有当前状态在 allowed 里才改，避免取消和完成互相覆盖。"""
        marks = ",".join("?" * len(allowed))
        rows = self._run(
            f"UPDATE jobs SET state=?, error=?, result=COALESCE(?, result), updated=? WHERE id=? AND state IN ({marks}) RETURNING id",
            (to, error, json.dumps(result, ensure_ascii=False) if result is not None else None, time.time(), job, *allowed),
        )
        return bool(rows)

    def report(self, job: str, stage: str, progress: float) -> None:
        self._run("UPDATE jobs SET stage=?, progress=?, updated=? WHERE id=? AND state='running'", (stage, round(progress, 3), time.time(), job))

    def next(self) -> str | None:
        rows = self._run("UPDATE jobs SET state='running', updated=? WHERE id=(SELECT id FROM jobs WHERE state='queued' ORDER BY created LIMIT 1) RETURNING id", (time.time(),))
        return rows[0]["id"] if rows else None

    def count(self, *states: str) -> int:
        return self._run(f"SELECT COUNT(*) n FROM jobs WHERE state IN ({','.join('?' * len(states))})", states)[0]["n"]

    def delete(self, job: str) -> None:
        self._run("DELETE FROM jobs WHERE id=?", (job,))

    def touch(self, job: str) -> None:
        self._run("UPDATE jobs SET updated=? WHERE id=?", (time.time(), job))

    def abandoned(self, before: float) -> list[str]:
        """删掉很久没有再传文件的任务，返回它们的编号。"""
        return [row["id"] for row in self._run("DELETE FROM jobs WHERE state='uploading' AND updated < ? RETURNING id", (before,))]

    def expired(self, before: float) -> list[str]:
        return [row["id"] for row in self._run("SELECT id FROM jobs WHERE updated < ? AND state NOT IN ('queued','running')", (before,))]
