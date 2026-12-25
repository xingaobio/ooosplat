"""一次重建：取画面 → 相机位置 → 抠图 → 训练泼溅 → 裁剪和转正。"""
from __future__ import annotations

import json
import os
import re
import shutil
import signal
import subprocess
import threading
import time
from pathlib import Path
from typing import Callable

import cv2
import numpy as np
from PIL import Image, ImageOps

from . import geometry
from .config import Config

VIDEO = {".mp4", ".mov", ".m4v", ".webm"}
PHOTO = {".jpg", ".jpeg", ".png", ".webp"}
# 少于这个数，纯几何重建不可靠。
MIN_PHOTOS = 20
Image.MAX_IMAGE_PIXELS = 120_000_000


class UserError(Exception):
    """原因在素材上，消息直接给用户看。"""


class Cancelled(Exception):
    pass


Report = Callable[[str, float], None]


class Pipeline:
    def __init__(self, config: Config, segmenter, report: Report, cancel: threading.Event):
        self.config, self.segmenter, self.report, self.cancel = config, segmenter, report, cancel

    def run(self, uploads: Path, work: Path, out: Path) -> dict:
        shutil.rmtree(work, ignore_errors=True)
        (work / "images").mkdir(parents=True)
        self.report("frames", 0.02)
        names = self.frames(uploads, work)
        self.look_for_pet(work, names)
        self.report("cameras", 0.12)
        model, registered = self.cameras(work, len(names))
        views, cameras = geometry.read_views(model), geometry.read_cameras(model)
        self.report("cutout", 0.4)
        masks = self.cutout(work, views)
        points = geometry.filter_points(model, 0.7, views, cameras, masks)
        if len(points) < 50:
            raise UserError("宠物身上能对上的细节太少。请在光线好的地方慢慢绕着拍，让宠物占画面一半以上。")
        # 毛色均匀的宠物稀疏点很少，用各个角度的轮廓补出起点，训练更快也更完整。
        geometry.add_hull_points(model, points, views, cameras, masks, lambda name: read_rgb(work / "images" / name))
        self.report("train", 0.5)
        ply = self.train(work, model)
        self.report("finish", 0.96)
        result = self.finish(ply, out, views, cameras, masks)
        self.archive(work, out, views, masks)
        return {**result, "frames": len(names), "registered": registered}

    # 数据平台要留下更多中间结果，见 studio/jobs.py；给用户用的服务什么都不留。
    def save_points(self, out: Path, points: np.ndarray) -> None:
        """points 已经转正：x 朝头，y 朝上。"""

    def archive(self, work: Path, out: Path, views: list[geometry.View], masks: dict[str, np.ndarray]) -> None:
        """训练完成后，工作目录删除前。"""

    # 取画面 ---------------------------------------------------------------
    def frames(self, uploads: Path, work: Path) -> list[str]:
        files = sorted(uploads.iterdir())
        videos = [f for f in files if f.suffix in VIDEO]
        photos = [f for f in files if f.suffix in PHOTO]
        if videos and photos or len(videos) > 1:
            raise UserError("一次请只传一段视频，或者只传照片。")
        if videos:
            return self.video_frames(videos[0], work)
        if len(photos) < MIN_PHOTOS:
            raise UserError(f"照片太少。请绕宠物一圈拍至少 {MIN_PHOTOS} 张，或者直接拍一段视频。")
        names = []
        for i, path in enumerate(photos):
            self.check()
            try:
                with Image.open(path) as image:
                    # 重新编码会丢掉照片里的定位等信息。
                    image = ImageOps.exif_transpose(image).convert("RGB")
                    image.thumbnail((self.config.long_edge,) * 2, Image.Resampling.LANCZOS)
                    names.append(f"{i:04d}.jpg")
                    image.save(work / "images" / names[-1], quality=95)
            except (OSError, ValueError, Image.DecompressionBombError) as error:
                raise UserError(f"第 {i + 1} 张照片打不开，请换成 JPG 或 PNG。") from error
        return names

    def video_frames(self, video: Path, work: Path) -> list[str]:
        probe = subprocess.run(
            ["ffprobe", "-v", "error", "-protocol_whitelist", "file", "-select_streams", "v:0", "-show_entries", "stream=codec_type:format=duration", "-of", "json", str(video)],
            capture_output=True, text=True, timeout=60)
        try:
            info = json.loads(probe.stdout)
            duration = float(info["format"]["duration"]) if info["streams"] else 0
        except (KeyError, ValueError):
            duration = 0
        if duration <= 0:
            raise UserError("这个视频打不开，请换成手机直接拍的 MP4 或 MOV。")
        if duration < 5:
            raise UserError("视频太短。请用 20 到 60 秒慢慢绕宠物一圈。")
        if duration > 180:
            raise UserError("视频太长。请剪到 3 分钟以内。")
        # 每个位置取 3 张候选，留下最清楚的一张。
        raw, rate, edge = work / "raw", 3 * self.config.frames / duration, self.config.long_edge
        raw.mkdir()
        self.command(["ffmpeg", "-v", "error", "-nostdin", "-protocol_whitelist", "file", "-i", str(video), "-map", "0:v:0",
                      "-vf", f"fps={min(rate, 30):.5f},scale='if(gt(iw,ih),min({edge},iw),-2)':'if(gt(iw,ih),-2,min({edge},ih))'", "-q:v", "2", str(raw / "%05d.jpg")], work / "ffmpeg.log")
        shots = sorted(raw.iterdir())
        group = max(1, len(shots) // self.config.frames)
        names = []
        for i in range(0, len(shots) - group + 1, group):
            self.check()
            best = max(shots[i : i + group], key=sharpness)
            names.append(f"{len(names):04d}.jpg")
            best.replace(work / "images" / names[-1])
        shutil.rmtree(raw)
        return names

    def look_for_pet(self, work: Path, names: list[str]) -> None:
        """先抽查几张，没有宠物就不用往下算。"""
        picks = [names[i] for i in np.linspace(0, len(names) - 1, 6).astype(int)]
        if sum(self.segmenter.mask(read_rgb(work / "images" / name)) is not None for name in picks) < 3:
            raise UserError("画面里没有认出狗或猫。请让整只宠物都在画面里，并且不要离太远。")

    # 相机位置 -------------------------------------------------------------
    def cameras(self, work: Path, total: int) -> tuple[Path, int]:
        colmap, gpu, db = str(self.config.colmap), str(int(self.config.gpu)), str(work / "colmap.db")
        images, sparse = str(work / "images"), work / "sparse"
        sparse.mkdir()
        self.command([colmap, "feature_extractor", "--database_path", db, "--image_path", images, "--ImageReader.camera_model", "SIMPLE_RADIAL", "--ImageReader.single_camera", str(int(same_size(work / "images"))), "--FeatureExtraction.use_gpu", gpu], work / "features.log")
        self.report("cameras", 0.18)
        self.command([colmap, "exhaustive_matcher", "--database_path", db, "--FeatureMatching.use_gpu", gpu], work / "matching.log")
        self.report("cameras", 0.28)
        self.command([colmap, "mapper", "--database_path", db, "--image_path", images, "--output_path", str(sparse)], work / "mapper.log", allow_failure=True)
        best, count = None, 0
        for i, folder in enumerate(sorted(sparse.iterdir())):
            text = work / f"model{i}"
            text.mkdir()
            self.command([colmap, "model_converter", "--input_path", str(folder), "--output_path", str(text), "--output_type", "TXT"], work / "convert.log")
            size = len(geometry.read_views(text))
            if size > count:
                best, count = text, size
        if best is None or count < max(10, total * 0.5):
            raise UserError("拍摄角度对不上。常见原因是宠物走动了、画面太糊，或者移动太快。请等它站稳或趴好，再慢慢绕一圈重拍。")
        return best, count

    # 抠图 -----------------------------------------------------------------
    def cutout(self, work: Path, views: list[geometry.View]) -> dict[str, np.ndarray]:
        """把画面写成带透明背景的 PNG，训练时背景不参与。"""
        masks: dict[str, np.ndarray] = {}
        target = work / "dataset/images"
        target.mkdir(parents=True)
        for i, view in enumerate(views):
            self.check()
            rgb = read_rgb(work / "images" / view.name)
            mask = self.segmenter.mask(rgb)
            if mask is not None:
                masks[view.name] = mask
                # 边缘收进一点并羽化，避免带上背景色。
                alpha = cv2.GaussianBlur(cv2.erode(mask, np.ones((3, 3), np.uint8)), (3, 3), 0)
                Image.fromarray(np.dstack([rgb, alpha])).save(target / f"{Path(view.name).stem}.png", compress_level=1)
            self.report("cutout", 0.4 + 0.1 * (i + 1) / len(views))
        if len(masks) < max(10, len(views) * 0.6):
            raise UserError("很多画面里认不出宠物。请让它占画面一半以上，避免被人或家具挡住。")
        return masks

    # 训练 -----------------------------------------------------------------
    def train(self, work: Path, model: Path) -> Path:
        dataset, sparse = work / "dataset", work / "dataset/sparse/0"
        sparse.mkdir(parents=True)
        kept = {path.stem for path in (dataset / "images").iterdir()}
        shutil.copy(model / "cameras.txt", sparse)
        shutil.copy(model / "points3D.txt", sparse)
        rows = []
        for line in filter(str.strip, (model / "images.txt").read_text().splitlines()):
            head, name = line.rsplit(" ", 1)
            if Path(name).stem in kept:
                rows.append(f"{head} {Path(name).stem}.png\n\n")
        (sparse / "images.txt").write_text("".join(rows))
        steps, export = self.config.steps, work / "export"
        export.mkdir()

        def follow(text: str) -> None:
            found = re.findall(r"Training progress: iteration=(\d+)", text)
            if found:
                self.report("train", 0.5 + 0.45 * min(1, int(found[-1]) / steps))

        self.command([str(self.config.brush), str(dataset), "--total-train-iters", str(steps), "--growth-stop-iter", str(int(steps * 0.6)), "--max-splats", str(self.config.max_splats),
                      "--max-resolution", str(self.config.long_edge), "--sh-degree", "1", "--alpha-mode", "transparent", "--match-alpha-weight", "0.2",
                      "--export-every", str(steps), "--export-path", str(export), "--export-name", "model.ply"], work / "train.log", follow=follow, env={"RUST_LOG": "warn,brush_cli=info"})
        if not (export / "model.ply").exists():
            raise RuntimeError("训练结束但没有输出模型")
        return export / "model.ply"

    # 收尾 -----------------------------------------------------------------
    def finish(self, ply: Path, out: Path, views: list, cameras: dict, masks: dict) -> dict:
        data = geometry.read_ply(ply)
        points = np.stack([data["x"], data["y"], data["z"]], 1).astype(float)
        share, seen = geometry.subject_share(points, views, cameras, masks)
        visible = 1 / (1 + np.exp(-data["opacity"].astype(float))) > 0.05
        keep = np.isfinite(points).all(1) & visible & (share > 0.5) & (seen > 0)
        if keep.sum() < 500:
            raise UserError("没能得到完整的模型。请换个光线更好、背景更干净的地方重拍。")
        turn = geometry.upright(views, points[keep])
        out.mkdir(parents=True, exist_ok=True)
        geometry.write_ply(out / "model.ply", data[keep])
        self.save_points(out, points[keep] @ turn.T)
        name = "model.ply"
        if self.config.splat_transform.exists():
            # SOG 约为 PLY 的十分之一，手机下载快很多。压缩失败不影响结果。
            try:
                self.command([str(self.config.splat_transform), "-q", "-w", *([] if self.config.gpu else ["-g", "cpu"]), str(out / "model.ply"), str(out / "model.sog")], ply.parent / "sog.log")
                name = "model.sog"
                (out / "model.ply").unlink()
            except RuntimeError:
                pass
        return {"model": name, "bytes": (out / name).stat().st_size, "splats": int(keep.sum()), "rotation": geometry.quaternion_from_rotation(turn), "coverage": geometry.coverage(views, points[keep], turn)}

    # 子进程 ---------------------------------------------------------------
    def check(self) -> None:
        if self.cancel.is_set():
            raise Cancelled

    def command(self, args: list[str], log: Path, allow_failure: bool = False, follow: Callable[[str], None] | None = None, env: dict[str, str] | None = None) -> None:
        """输出写日志。取消时结束整个进程组，不留下占着显卡的子进程。"""
        self.check()
        with log.open("ab") as file:
            process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=file, stderr=subprocess.STDOUT, start_new_session=True, env={**os.environ, **(env or {})})
        try:
            while True:
                try:
                    code = process.wait(1)
                    break
                except subprocess.TimeoutExpired:
                    self.check()
                    if follow:
                        with log.open("rb") as file:
                            file.seek(max(0, log.stat().st_size - 4096))
                            follow(file.read().decode("utf-8", "replace"))
        finally:
            if process.poll() is None:
                stop(process)
        if code and not allow_failure:
            raise RuntimeError(f"{Path(args[0]).name} {args[1]} 退出码 {code}，见 {log.name}")


def stop(process: subprocess.Popen) -> None:
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(process.pid, sig)
            process.wait(5)
            return
        except ProcessLookupError:
            return
        except subprocess.TimeoutExpired:
            time.sleep(0)


def read_rgb(path: Path) -> np.ndarray:
    with Image.open(path) as image:
        return np.asarray(image.convert("RGB"))


def sharpness(path: Path) -> float:
    grey = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
    return float(cv2.Laplacian(grey, cv2.CV_64F).var()) if grey is not None else -1


def same_size(folder: Path) -> bool:
    sizes = set()
    for path in folder.iterdir():
        with Image.open(path) as image:
            sizes.add(image.size)
    return len(sizes) == 1
