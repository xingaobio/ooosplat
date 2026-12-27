"""后台处理。轻的任务（侧面照）和重的任务（3D 重建）各用一个线程，照片不用等视频。"""
from __future__ import annotations

import json
import logging
import shutil
import threading
from pathlib import Path
from typing import Any, Callable

import numpy as np
from PIL import Image

from .. import geometry
from ..config import Config
from ..pipeline import Cancelled, Pipeline, UserError, read_rgb
from ..segment import PetSegmenter
from .db import Database
from .files import Files, check_video, grab, open_photo, save_photo
from .library import Library
from .measure import Measurer
from .outline import CUTTER, POSER, Outliner
from .recognise import MODEL, Recogniser, pack
from .ruler import find_ruler, hide_ruler
from .top import find_top, measure_top, measured

log = logging.getLogger("petfit.studio")
SIDE_FRAMES = 40
SET_PHOTOS = 20
# 视频里用几张画面判断品种。
LOOKS = 5
# 视频里挑出几张最像正侧面的画面细看。
CLOSE = 4


class StudioPipeline(Pipeline):
    """和给用户用的重建相同，多留下量尺寸的点云，以及以后训练模型用的画面、蒙版和相机。"""

    def save_points(self, out: Path, points: np.ndarray) -> None:
        points.astype("<f4").tofile(out / "points.f32")

    def archive(self, work: Path, out: Path, views: list[geometry.View], masks: dict[str, np.ndarray]) -> None:
        target = out / "dataset"
        for name in ("images", "masks"):
            (target / name).mkdir(parents=True)
        for name, mask in masks.items():
            shutil.copy(work / "images" / name, target / "images")
            Image.fromarray(mask).save(target / "masks" / f"{Path(name).stem}.png")
        shutil.copytree(work / "dataset/sparse/0", target / "sparse")


class Lane(threading.Thread):
    """一次处理一个。"""

    def __init__(self, kind: str, db: Database, ready: Callable[[], bool], work: Callable[[dict, threading.Event], dict]):
        super().__init__(daemon=True, name=f"studio-{kind}")
        self.kind, self.db, self.ready, self.work = kind, db, ready, work
        self.wake, self.closing = threading.Event(), threading.Event()
        self._current: tuple[str, threading.Event] | None = None
        self._lock = threading.Lock()

    def cancel(self, run: str) -> None:
        with self._lock:
            if self._current and self._current[0] == run:
                self._current[1].set()

    def close(self) -> None:
        self.closing.set()
        self.wake.set()
        with self._lock:
            if self._current:
                self._current[1].set()
        self.join(15)

    def run(self) -> None:
        while not self.closing.is_set():
            job = self.db.take(self.kind) if self.ready() else None
            if not job:
                self.wake.wait(5)
                self.wake.clear()
                continue
            cancel = threading.Event()
            with self._lock:
                self._current = (job["id"], cancel)
            # 登记之前就已删除的不再开始。
            if self.closing.is_set() or not self.db.one("SELECT id FROM runs WHERE id=?", job["id"]):
                cancel.set()
            try:
                self.db.finish(job["id"], "done", result=self.work(job, cancel))
            except Cancelled:
                pass  # 关闭时保持 running，下次启动重新排队；被删除的已经没有记录。
            except UserError as error:
                self.db.finish(job["id"], "failed", str(error))
            except Exception:
                log.exception("处理 %s 失败", job["id"])
                self.db.finish(job["id"], "failed", "处理时出错了，请重试。详细原因在运行平台的窗口里。")
            finally:
                with self._lock:
                    self._current = None


class Processor:
    def __init__(self, config: Config, db: Database, files: Files, measurer: Measurer):
        self.config, self.db, self.files, self.measurer = config, db, files, measurer
        self.side = Lane("side", db, lambda: not self.missing("side"), self.do_side)
        self.scan = Lane("scan", db, lambda: not self.missing("scan"), self.do_scan)
        self.library = Library(db)
        self._recogniser: Recogniser | None = None
        self._outliner: Outliner | None = None
        self._segmenters: dict[str, PetSegmenter] = {}

    def missing(self, kind: str) -> list[str]:
        """还缺哪些程序。缺的时候任务留在队列里，装好后自动继续。"""
        engines = self.config.missing()
        return self.measurer.missing() + [name for name in engines if kind == "scan" or name == "抠图模型"]

    def start(self) -> None:
        self.side.start()
        self.scan.start()

    def close(self) -> None:
        self.side.close()
        self.scan.close()

    def cancel(self, runs: list[str]) -> None:
        for run in runs:
            self.side.cancel(run)
            self.scan.cancel(run)

    def segmenter(self, lane: str):
        # 解释器不能跨线程共用。
        if lane not in self._segmenters:
            self._segmenters[lane] = PetSegmenter(self.config.model)
        return self._segmenters[lane]

    def recogniser(self) -> Recogniser | None:
        """没有下载识别模型时，物种和品种由用户选，其他照常。"""
        if self._recogniser is None and MODEL.exists():
            self._recogniser = Recogniser()
        return self._recogniser

    def outliner(self) -> Outliner | None:
        """没有下载抠图和关节点模型时，用只看轮廓的老办法。"""
        if self._outliner is None and CUTTER.exists() and POSER.exists():
            self._outliner = Outliner(self.segmenter("side"))
        return self._outliner

    # 排队 -----------------------------------------------------------------
    def add_media(self, media: dict) -> None:
        with self.db.transaction():
            self.db.queue(media["record"], "side", media["id"])
            if media["kind"] == "video":
                self.db.queue(media["record"], "scan", media["id"])
        self.wake()

    def redo(self, media: dict) -> None:
        with self.db.transaction():
            # 正在量的侧面照用的是改动前的设置，停下重来。3D 重建很久，而且到最后量尺寸时才看物种，所以让它做完。
            stale = self.db.all("SELECT id FROM runs WHERE media=? AND kind='side' AND state='running'", media["id"])
            # 做好的 3D 模型留到新的做完再换。
            self.db.all("DELETE FROM runs WHERE media=? AND (state='failed' OR (state IN ('running','done') AND kind='side'))", media["id"])
            waiting = {run["kind"] for run in self.db.all("SELECT kind FROM runs WHERE media=? AND state IN ('queued','running')", media["id"])}
            for kind in ("side", "scan") if media["kind"] == "video" else ("side",):
                if kind not in waiting:
                    self.db.queue(media["record"], kind, media["id"])
        self.cancel([run["id"] for run in stale])
        self.wake()

    def redo_pet(self, pet: str, but: str = "") -> None:
        """猫和狗按不同的体型比例量，改了物种要全部重新量。"""
        for media in self.db.all("SELECT media.* FROM media JOIN records ON records.id=media.record WHERE pet=? AND media.id<>?", pet, but):
            self.redo(media)

    def add_photo_set(self, record: str) -> bool:
        """同一条记录的照片够多时，一起做 3D 重建。"""
        with self.db.transaction():
            if self.db.one("SELECT id FROM runs WHERE record=? AND media IS NULL AND state IN ('queued','running')", record):
                return False
            if len(self.photos(record)) < SET_PHOTOS:
                raise UserError(f"3D 重建至少要 {SET_PHOTOS} 张绕着拍的照片。")
            self.db.queue(record, "scan", None)
        self.wake()
        return True

    def photos(self, record: str) -> list[dict]:
        return self.db.all("SELECT * FROM media WHERE record=? AND kind='photo' ORDER BY created", record)

    def wake(self) -> None:
        self.side.wake.set()
        self.scan.wake.set()

    # 侧面照 ---------------------------------------------------------------
    def species(self, record: str) -> str:
        found = self.db.one("SELECT species FROM pets JOIN records ON records.pet=pets.id WHERE records.id=?", record)
        if not found:
            raise Cancelled
        return found["species"]

    def do_side(self, run: dict, cancel: threading.Event) -> dict:
        media = self.db.one("SELECT * FROM media WHERE id=?", run["media"])
        if cancel.is_set() or not media:
            raise Cancelled
        folder, work = self.files.derived(media["id"]), self.files.temporary(run["id"])
        shutil.rmtree(work, ignore_errors=True)
        work.mkdir()
        try:
            if media["kind"] == "photo":
                result = self.one_side([folder / "image.jpg"], media, work, folder, cancel)
            elif media["points"]:
                # 人工标过的画面不再更换，否则标点就对不上了。
                result = self.one_side([folder / "image.jpg"], media, work, folder, cancel)
            else:
                self.db.report(run["id"], "frames", 0.05)
                video = self.files.original(media)
                shots = grab(video, work / "frames", check_video(video), SIDE_FRAMES, 1280)
                result = self.one_side(shots, media, work, folder, cancel, lambda share: self.db.report(run["id"], "cutout", 0.1 + 0.8 * share))
            if media["points"]:
                result.update(self.from_points(json.loads(media["points"]), media["view"], self.species(run["record"])))
            return result
        finally:
            shutil.rmtree(work, ignore_errors=True)
            if not self.db.one("SELECT id FROM media WHERE id=?", media["id"]):
                shutil.rmtree(folder, ignore_errors=True)

    def one_side(self, shots: list[Path], media: dict, work: Path, folder: Path, cancel: threading.Event, report: Callable[[float], None] = lambda _: None) -> dict[str, Any]:
        """抠图，判断是什么猫狗，再找最正的侧面标点、量比例。"""
        masks, joints, segmenter, outliner = {}, {}, self.segmenter("side"), self.outliner()
        picked = outliner.rank([read_rgb(shot) for shot in shots])[:CLOSE] if outliner and len(shots) > CLOSE else range(len(shots))
        for done, i in enumerate(picked):
            if cancel.is_set():
                raise Cancelled
            if outliner:
                outline = outliner.find(hide_ruler(read_rgb(shots[i])))
                mask = outline.mask if outline else None
                joints[i] = outline.joints.tolist() if outline else None
            else:
                mask = segmenter.mask(read_rgb(shots[i]))
            if mask is not None:
                (work / f"{i}.mask").write_bytes((mask > 0).astype(np.uint8).tobytes())
                masks[i] = mask
            report((done + 1) / len(picked))
        if cancel.is_set():
            raise Cancelled
        # 俯拍照只用来量胸宽。从背上看不清品种，所以也不拿它判断。
        seek = {"top": measure_top, "": find_top}.get(media["view"]) if media["kind"] == "photo" and joints.get(0) else None
        top = seek(masks[0], np.array(joints[0])) if seek else None
        if top or media["view"] == "top":
            if masks:
                Image.fromarray(masks[0]).save(folder / "mask.png")
            with Image.open(folder / "image.jpg") as image:
                return {"width": image.width, "height": image.height, **({"note": "", "top": top, **measured(top)} if top else {"note": "没能自动量出胸宽，请手动标点。", "view": "top"})}
        look = self.identify(shots, masks, media)
        species = self.species(media["record"])
        found = self.measurer.ask(kind="side", species=species, masks=[{"path": str(work / f"{i}.mask"), "width": m.shape[1], "height": m.shape[0], **({"joints": joints[i]} if joints else {})} for i, m in masks.items()]) if masks else []
        # 正侧面时身体看起来最长。只看轮廓时最长的一张可能是误判，画面多时取第二长。
        ranked = sorted(((a["trusted"], a["raw"]["back"] / a["raw"]["height"], i, a) for i, a in zip(masks, found) if a), key=lambda r: r[:2], reverse=True)
        chosen = ranked[1] if not joints and len(ranked) > 3 and ranked[1][0] else ranked[0] if ranked else None
        index = chosen[2] if chosen else next(iter(masks), 0)
        if len(shots) > 1:
            save_photo(open_photo(shots[index]), folder)
        if index in masks:
            Image.fromarray(masks[index]).save(folder / "mask.png")
        with Image.open(folder / "image.jpg") as image:
            size: dict[str, Any] = {"width": image.width, "height": image.height, **look}
        if ruler := find_ruler(read_rgb(folder / "image.jpg")):
            size["ruler"] = ruler
        if not chosen:
            return {**size, "note": "没有找到站立的正侧面，已存档。需要时可以手动标点。" if masks else "没有认出猫或狗，已存档。需要时可以手动标点。"}
        answer = chosen[3]
        if answer["trusted"]:
            return {**size, "auto": answer["landmarks"], "raw": answer["raw"], "note": ""}
        # 不可信的只留作手动调整的起点，不给尺寸。
        note = "自动标点的比例不太对，请检查标点。常见原因是扭头、没站直，或者把旁边的人也抠进来了。" if answer["landmarks"]["sideOn"] else "看起来是斜着拍的，尺寸会不准。请换一张正侧面照片。"
        return {**size, "auto": answer["landmarks"], "note": note}

    def identify(self, shots: list[Path], masks: dict[int, np.ndarray], media: dict) -> dict[str, str]:
        """判断物种、品种和毛型。物种变了，这一只之前的素材要按新的体型重新量。"""
        recogniser = self.recogniser()
        if not recogniser:
            return {}
        if not masks:
            # 抠图没认出来时看整张。画面里可能没有猫狗，所以已有别的照片可看时就不用它。
            if self.db.one("SELECT runs.id FROM runs JOIN records ON records.id=runs.record WHERE records.pet=(SELECT pet FROM records WHERE id=?) AND json_extract(runs.result,'$.look') IS NOT NULL", media["record"]):
                return {}
            whole = read_rgb(shots[len(shots) // 2])
            shots, masks = [shots[len(shots) // 2]], {0: np.ones(whole.shape[:2], np.uint8)}
        # 宠物占得越大，看得越清楚。
        chosen = sorted(masks, key=lambda i: -np.count_nonzero(masks[i]))[:LOOKS]
        look = np.mean([recogniser.look(read_rgb(shots[i]), masks[i]) for i in chosen], axis=0)
        pet = self.db.one("SELECT pet FROM records WHERE id=?", media["record"])
        if pet and self.library.identify(pet["pet"], media["id"], look):
            self.redo_pet(pet["pet"], but=media["id"])
        return {"look": pack(look)}

    def from_points(self, marked: dict, view: str, species: str) -> dict[str, Any]:
        """人工检查过的标点 → 比例。"""
        out: dict[str, Any] = {"note": "", "checked": True}
        points = marked["points"]
        if view == "top":
            return out | measured(points)
        card = [points.get("cardA"), points.get("cardB")]
        if all(card):
            out["card"] = float(np.hypot(card[0]["x"] - card[1]["x"], card[0]["y"] - card[1]["y"]))
        body = {name: p for name, p in points.items() if name not in ("cardA", "cardB", "ground", "belly")}
        out["raw"] = self.measurer.ask(kind="points", species=species, points=body, ground=points["ground"]["y"], **({"belly": points["belly"]} if points.get("belly") else {}))
        return out

    # 3D 重建 --------------------------------------------------------------
    def do_scan(self, run: dict, cancel: threading.Event) -> dict:
        uploads, work, out = (self.files.temporary(f"{run['id']}-{name}") for name in ("in", "work", "out"))
        for folder in (uploads, work, out):
            shutil.rmtree(folder, ignore_errors=True)
        uploads.mkdir()
        try:
            if run["media"]:
                media = self.db.one("SELECT * FROM media WHERE id=?", run["media"])
                if not media:
                    raise Cancelled
                (uploads / f"0000{media['suffix']}").symlink_to(self.files.original(media).resolve())
            else:
                for i, media in enumerate(self.photos(run["record"])):
                    (uploads / f"{i:04d}.jpg").symlink_to((self.files.derived(media["id"]) / "image.jpg").resolve())
            result = self.pipeline(run["id"], cancel).run(uploads, work, out)
            # 重建期间物种可能改过，所以现在才看；量的时候又改了就再量一次。
            species = ""
            while species != (now := self.species(run["record"])):
                species = now
                sizes = self.scan_sizes(species, out / "points.f32")
            result |= sizes
            with self.db.transaction():
                if cancel.is_set() or not self.db.one("SELECT id FROM runs WHERE id=?", run["id"]):
                    raise Cancelled
                shutil.move(out, self.files.derived(run["id"]))
                # 同一素材只留最新的模型。
                old = self.db.all("SELECT id FROM runs WHERE record=? AND kind='scan' AND media IS ? AND id<>? AND state IN ('done','failed')", run["record"], run["media"], run["id"])
                for row in old:
                    self.db.all("DELETE FROM runs WHERE id=?", row["id"])
            self.files.remove([], [row["id"] for row in old])
            return result
        finally:
            for folder in (uploads, work, out):
                shutil.rmtree(folder, ignore_errors=True)

    def scan_sizes(self, species: str, points: Path) -> dict[str, Any]:
        try:
            sizes = self.measurer.ask(kind="scan", species=species, path=str(points))
        except RuntimeError as error:
            log.warning("量不出尺寸：%s", error)
            return {"note": "模型做好了，但自动量不出尺寸。常见原因是没有站直。"}
        return {**sizes, "note": "没能在模型上找准颈根和尾根，尺寸是整体贴合得到的，误差会大一些。" if sizes["method"] == "align" else ""}

    def pipeline(self, run: str, cancel: threading.Event) -> Pipeline:
        return StudioPipeline(self.config, self.segmenter("scan"), lambda stage, progress: self.db.report(run, stage, progress), cancel)
