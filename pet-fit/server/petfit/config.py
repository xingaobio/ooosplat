"""全部设置来自环境变量，方便放进容器。"""
from __future__ import annotations

import os
import platform
import shutil
from dataclasses import dataclass
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]


@dataclass(frozen=True)
class Config:
    data: Path
    colmap: Path
    brush: Path
    model: Path
    splat_transform: Path
    web: Path
    # 没有口令时只允许本机访问，见 app.py。
    key: str
    gpu: bool
    frames: int = 120
    long_edge: int = 1280
    steps: int = 7000
    max_splats: int = 200_000
    max_file_bytes: int = 600 * 1024 * 1024
    max_files: int = 200
    max_waiting: int = 20
    keep_days: float = 7

    @staticmethod
    def from_env() -> "Config":
        env = os.environ
        mac = platform.system() == "Darwin"
        engines = Path(env.get("PETFIT_ENGINES", REPO / ("engines/macos/arm64" if mac else "engines/linux")))
        gpu = env.get("PETFIT_GPU", "auto")
        return Config(
            data=Path(env.get("PETFIT_DATA", REPO / ".cache/pet-fit-server")),
            colmap=engines / "colmap/bin/colmap",
            brush=engines / ("bin/brush_app" if mac else "brush/brush_app"),
            model=Path(env.get("PETFIT_MODEL", REPO / ".cache/pet-fit-models/deeplab_v3.tflite")),
            splat_transform=Path(env.get("PETFIT_SPLAT_TRANSFORM", REPO / "node_modules/.bin/splat-transform")),
            web=Path(env.get("PETFIT_WEB", REPO / ".cache/pet-fit")),
            key=env.get("PETFIT_KEY", ""),
            gpu=shutil.which("nvidia-smi") is not None if gpu == "auto" else gpu == "1",
            frames=int(env.get("PETFIT_FRAMES", 120)),
            long_edge=int(env.get("PETFIT_LONG_EDGE", 1280)),
            steps=int(env.get("PETFIT_STEPS", 7000)),
            max_splats=int(env.get("PETFIT_MAX_SPLATS", 200_000)),
            keep_days=float(env.get("PETFIT_KEEP_DAYS", 7)),
        )

    def missing(self) -> list[str]:
        needed = {"COLMAP": self.colmap, "Brush": self.brush, "抠图模型": self.model}
        out = [name for name, path in needed.items() if not path.exists()]
        return out + [name for name in ("ffmpeg", "ffprobe") if not shutil.which(name)]
