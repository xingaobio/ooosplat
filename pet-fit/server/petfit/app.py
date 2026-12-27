"""重建服务的接口。同一个地址也提供网页，所以不需要跨域设置。"""
from __future__ import annotations

import hmac
import re
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .config import Config
from .pipeline import PHOTO, VIDEO
from .store import ACTIVE, Store
from .worker import Worker

LOCAL = {"127.0.0.1", "::1"}
# 一小时没有收到新内容，就当作用户已经离开。
UPLOAD_IDLE = 3600


def create_app(config: Config | None = None, worker_type: type[Worker] = Worker) -> FastAPI:
    config = config or Config.from_env()
    store = Store(config.data / "jobs.sqlite")
    worker = worker_type(config, store)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        worker.start()
        yield
        worker.close()

    app = FastAPI(title="pet-fit reconstruction", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)

    def allowed(request: Request) -> None:
        if config.key:
            given = request.headers.get("authorization", "").removeprefix("Bearer ")
            if not hmac.compare_digest(given.encode(), config.key.encode()):
                raise HTTPException(401, "口令不对")
        elif (request.client and request.client.host) not in LOCAL or "x-forwarded-for" in request.headers:
            raise HTTPException(403, "对外开放前请先设置 PETFIT_KEY")

    def find(job: str) -> dict:
        found = store.get(job) if re.fullmatch(r"[0-9a-f]{32}", job) else None
        if not found:
            raise HTTPException(404, "找不到这个任务，可能已经过期删除")
        return found

    def view(job: dict) -> dict:
        return {key: job[key] for key in ("id", "state", "stage", "progress", "error", "result", "ahead") if key in job}

    @app.get("/api/health")
    def health() -> dict:
        return {"service": "pet-fit", "ready": not config.missing(), "missing": config.missing(), "gpu": config.gpu, "needsKey": bool(config.key), "maxFileBytes": config.max_file_bytes, "maxFiles": config.max_files}

    @app.post("/api/jobs", dependencies=[Depends(allowed)], status_code=201)
    def create() -> dict:
        if config.missing():
            raise HTTPException(503, "重建服务还没有装好：缺少" + "、".join(config.missing()))
        for job in store.abandoned(time.time() - UPLOAD_IDLE):
            worker.remove(job)
        if store.count(*ACTIVE) >= config.max_waiting:
            raise HTTPException(429, "排队的人太多了，请稍后再试")
        job = store.create()
        (worker.folder(job) / "uploads").mkdir(parents=True)
        return view(find(job))

    @app.put("/api/jobs/{job}/files/{index}", dependencies=[Depends(allowed)], status_code=204)
    async def upload(job: str, index: int, name: str, request: Request) -> None:
        if find(job)["state"] != "uploading":
            raise HTTPException(409, "这个任务已经开始，不能再加文件")
        suffix = Path(name).suffix.lower()
        if suffix not in VIDEO | PHOTO:
            raise HTTPException(415, "只支持 MP4、MOV、WebM 视频和 JPG、PNG、WebP 照片")
        if not 0 <= index < config.max_files:
            raise HTTPException(413, f"一次最多 {config.max_files} 个文件")
        # 文件名由服务决定，不使用用户给的名字。
        folder = worker.folder(job) / "uploads"
        part, size, told = folder.parent / f"{index:04d}.part", 0, time.time()
        store.touch(job)
        try:
            with part.open("wb") as file:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > config.max_file_bytes:
                        raise HTTPException(413, f"单个文件不能超过 {config.max_file_bytes // 1024 // 1024} MB")
                    file.write(chunk)
                    if time.time() - told > 60:
                        told = time.time()
                        store.touch(job)
            if not size:
                raise HTTPException(400, "文件是空的")
            for old in folder.glob(f"{index:04d}.*"):
                old.unlink()
            part.replace(folder / f"{index:04d}{suffix}")
        finally:
            part.unlink(missing_ok=True)

    @app.post("/api/jobs/{job}/start", dependencies=[Depends(allowed)])
    def start(job: str) -> dict:
        find(job)
        if not any((worker.folder(job) / "uploads").glob("*")):
            raise HTTPException(400, "还没有上传文件")
        if not store.move(job, "queued", "uploading"):
            raise HTTPException(409, "这个任务已经开始了")
        worker.wake.set()
        return view(find(job))

    @app.get("/api/jobs/{job}", dependencies=[Depends(allowed)])
    def status(job: str) -> dict:
        return view(find(job))

    @app.get("/api/jobs/{job}/model", dependencies=[Depends(allowed)])
    def model(job: str) -> FileResponse:
        found = find(job)
        if found["state"] != "done":
            raise HTTPException(409, "模型还没有做好")
        return FileResponse(worker.folder(job) / "out" / found["result"]["model"], media_type="application/octet-stream")

    @app.delete("/api/jobs/{job}", dependencies=[Depends(allowed)], status_code=204)
    def delete(job: str) -> None:
        """取消并删除素材和模型。正在运行的由工作线程收尾后清掉文件夹。"""
        find(job)
        store.delete(job)
        worker.cancel(job)
        if not worker.running(job):
            worker.remove(job)

    if config.web.is_dir():
        app.mount("/", StaticFiles(directory=config.web, html=True))
    return app
