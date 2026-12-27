"""素材入库：原件原样保存，另存一份去掉定位信息的预览图供网页和处理使用。"""
from __future__ import annotations

import io
import json
import shutil
import subprocess
from pathlib import Path

from PIL import Image, ImageCms, ImageOps, UnidentifiedImageError
from pillow_heif import register_heif_opener

from ..pipeline import PHOTO, VIDEO, UserError

register_heif_opener()
PHOTOS = PHOTO | {".heic", ".heif"}
VIDEOS = VIDEO
EDGE, THUMB = 2048, 480


class Files:
    def __init__(self, root: Path):
        self.root = root
        for name in ("media", "derived", "tmp"):
            (root / name).mkdir(parents=True, exist_ok=True)
        # 上次没传完的。
        for path in (root / "tmp").iterdir():
            shutil.rmtree(path) if path.is_dir() else path.unlink()

    def original(self, media: dict) -> Path:
        return self.root / "media" / f"{media['id']}{media['suffix']}"

    def derived(self, id: str) -> Path:
        return self.root / "derived" / id

    def temporary(self, name: str) -> Path:
        return self.root / "tmp" / name

    def remove(self, media: list[dict], runs: list[str]) -> None:
        for item in media:
            self.original(item).unlink(missing_ok=True)
            shutil.rmtree(self.derived(item["id"]), ignore_errors=True)
        for run in runs:
            shutil.rmtree(self.derived(run), ignore_errors=True)


def open_photo(path: Path) -> Image.Image:
    """按拍摄方向转正，并转成 sRGB（iPhone 照片是 P3 色域）。"""
    try:
        with Image.open(path) as image:
            profile = image.info.get("icc_profile")
            image = ImageOps.exif_transpose(image).convert("RGB")
        if profile:
            try:
                image = ImageCms.profileToProfile(image, ImageCms.ImageCmsProfile(io.BytesIO(profile)), ImageCms.createProfile("sRGB")) or image
            except ImageCms.PyCMSError:
                pass
    except (OSError, ValueError, UnidentifiedImageError, Image.DecompressionBombError) as error:
        raise UserError("这张照片打不开，请换成 JPG、PNG 或 HEIC。") from error
    image.info.clear()
    return image


def save_photo(image: Image.Image, folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    small = image.copy()
    small.thumbnail((EDGE, EDGE), Image.Resampling.LANCZOS)
    small.save(folder / "image.jpg", quality=92)
    save_thumb(small, folder)


def save_thumb(image: Image.Image, folder: Path) -> None:
    small = image.copy()
    small.thumbnail((THUMB, THUMB), Image.Resampling.LANCZOS)
    small.save(folder / "thumb.jpg", quality=82)


def check_video(path: Path) -> float:
    try:
        probe = subprocess.run(["ffprobe", "-v", "error", "-protocol_whitelist", "file", "-select_streams", "v:0", "-show_entries", "stream=codec_type:format=duration", "-of", "json", str(path)], capture_output=True, text=True, timeout=60)
    except FileNotFoundError as error:
        raise UserError("还没有安装 FFmpeg，暂时不能处理视频。") from error
    try:
        info = json.loads(probe.stdout)
        duration = float(info["format"]["duration"]) if info["streams"] else 0
    except (KeyError, ValueError):
        duration = 0
    if duration <= 0:
        raise UserError("这个视频打不开，请换成手机直接拍的 MP4 或 MOV。")
    return duration


def grab(video: Path, folder: Path, duration: float, count: int, edge: int) -> list[Path]:
    """在整段视频里均匀取画面。"""
    folder.mkdir(parents=True, exist_ok=True)
    subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-y", "-protocol_whitelist", "file", "-i", str(video), "-map", "0:v:0", "-frames:v", str(count),
                    "-vf", f"fps={count / duration:.5f},scale='if(gt(iw,ih),min({edge},iw),-2)':'if(gt(iw,ih),-2,min({edge},ih))'", "-q:v", "2", str(folder / "%04d.jpg")], check=True, timeout=900, capture_output=True)
    return sorted(folder.glob("*.jpg"))
