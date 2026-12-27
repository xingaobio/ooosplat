"""一次只跑一个任务，因为显卡只有一块。"""
from __future__ import annotations

import logging
import shutil
import threading
import time
from pathlib import Path

from .config import Config
from .pipeline import Cancelled, Pipeline, UserError
from .segment import PetSegmenter
from .store import Store

log = logging.getLogger("petfit")


class Worker(threading.Thread):
    def __init__(self, config: Config, store: Store):
        super().__init__(daemon=True, name="petfit-worker")
        self.config, self.store = config, store
        self.wake, self.closing = threading.Event(), threading.Event()
        self._lock = threading.Lock()
        self._current: tuple[str, threading.Event] | None = None
        self._segmenter = None

    def folder(self, job: str) -> Path:
        return self.config.data / "jobs" / job

    def cancel(self, job: str) -> None:
        with self._lock:
            if self._current and self._current[0] == job:
                self._current[1].set()

    def running(self, job: str) -> bool:
        with self._lock:
            return bool(self._current and self._current[0] == job)

    def close(self) -> None:
        self.closing.set()
        self.wake.set()
        with self._lock:
            if self._current:
                self._current[1].set()
        self.join(15)

    def run(self) -> None:
        cleaned = 0.0
        while not self.closing.is_set():
            if time.time() - cleaned > 3600:
                cleaned = time.time()
                for job in self.store.expired(cleaned - self.config.keep_days * 86400):
                    self.remove(job)
            job = self.store.next()
            if job:
                self.work(job)
            else:
                self.wake.wait(5)
                self.wake.clear()

    def remove(self, job: str) -> None:
        shutil.rmtree(self.folder(job), ignore_errors=True)
        self.store.delete(job)

    def pipeline(self, job: str, cancel: threading.Event) -> Pipeline:
        self._segmenter = self._segmenter or PetSegmenter(self.config.model)
        return Pipeline(self.config, self._segmenter, lambda stage, progress: self.store.report(job, stage, progress), cancel)

    def work(self, job: str) -> None:
        folder, cancel = self.folder(job), threading.Event()
        with self._lock:
            self._current = (job, cancel)
        # 在登记之前就已经取消或删除的任务不再开始。
        now = self.store.get(job)
        if not now or now["state"] != "running":
            cancel.set()
        keep_uploads = False
        try:
            result = self.pipeline(job, cancel).run(folder / "uploads", folder / "work", folder / "out")
            self.store.move(job, "done", "running", result=result)
        except Cancelled:
            # 服务关闭时保留素材，下次启动重新排队。
            keep_uploads = self.closing.is_set()
            if not keep_uploads:
                self.store.move(job, "cancelled", "running")
        except UserError as error:
            self.store.move(job, "failed", "running", error=str(error))
        except Exception:
            log.exception("任务 %s 失败", job)
            self.store.move(job, "failed", "running", error="重建时出错了，请重试。多次失败请联系我们。")
            self.save_logs(folder)
        finally:
            with self._lock:
                self._current = None
            # 原始照片和视频用完就删，只留模型。
            shutil.rmtree(folder / "work", ignore_errors=True)
            if not keep_uploads:
                shutil.rmtree(folder / "uploads", ignore_errors=True)
            if self.store.get(job) is None:
                shutil.rmtree(folder, ignore_errors=True)

    def save_logs(self, folder: Path) -> None:
        (folder / "logs").mkdir(exist_ok=True)
        for path in (folder / "work").glob("*.log"):
            shutil.copy(path, folder / "logs")
