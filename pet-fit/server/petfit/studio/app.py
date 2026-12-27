"""猫狗数据平台的接口。单人或小团队在自己的电脑上使用。"""
from __future__ import annotations

import hashlib
import hmac
import json
import re
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal

from fastapi import Body, Depends, FastAPI, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask

from ..config import Config
from ..pipeline import UserError
from . import exchange, references, sizing, top
from .breeds import breeds
from .db import Database, new_id
from .files import PHOTOS, VIDEOS, Files, check_video, grab, open_photo, save_photo, save_thumb
from .jobs import SET_PHOTOS, Processor
from .library import Library, clean_measurements, clean_record
from .measure import Measurer
from .ruler import sheet as ruler_sheet
from .names import COATS, DIMENSIONS, FURS, METHODS, SEXES, SPECIES

LOCAL = {"127.0.0.1", "::1"}
LOCAL_NAMES = {"127.0.0.1", "localhost", "[::1]"}
COOKIE = "petfit-studio"
# 网页只能拿这些处理结果。
SERVED = {"image.jpg", "thumb.jpg", "mask.png", "model.sog", "model.ply"}
POINTS = {"neckBase", "tailBase", "chestTop", "chestBottom", "neckTop", "neckBottom", "ground"}
OPTIONAL = {"belly", "cardA", "cardB"}
TOP_POINTS = set(top.POINTS)


def create_app(config: Config, script: Path, web: Path, processor_type: type[Processor] = Processor) -> FastAPI:
    db, files, measurer = Database(config.data / "library.sqlite"), Files(config.data), Measurer(script)
    library, processor = Library(db), processor_type(config, db, files, measurer)
    references.sync(db)
    token = hmac.new(config.key.encode(), b"petfit-studio", hashlib.sha256).hexdigest()
    failures: list[float] = []

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        processor.start()
        yield
        processor.close()
        db.close()

    app = FastAPI(title="pet-fit studio", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)

    @app.exception_handler(UserError)
    async def told(_: Request, error: UserError) -> JSONResponse:
        return JSONResponse({"detail": str(error)}, 400)

    def signed_in(request: Request) -> bool:
        return hmac.compare_digest(request.cookies.get(COOKIE, "").encode(), token.encode())

    def allowed(request: Request) -> None:
        # 自定义请求头会触发跨域预检，别的网站就不能借浏览器改这里的数据。
        if request.method not in ("GET", "HEAD") and request.headers.get("x-petfit") != "1":
            raise HTTPException(403, "请从平台页面操作")
        if config.key:
            if not signed_in(request):
                raise HTTPException(401, "请先输入口令")
            return
        # 没有口令时只给本机用，并检查地址栏里的名字，防止别的网站把域名指到本机。
        host = re.sub(r":\d+$", "", request.headers.get("host", ""))
        if (request.client and request.client.host) not in LOCAL or host not in LOCAL_NAMES or "x-forwarded-for" in request.headers:
            raise HTTPException(403, "其他设备要访问，请设置 PETFIT_KEY 后重新启动")

    guard = [Depends(allowed)]

    def find(table: str, id: str) -> dict[str, Any]:
        found = db.one(f"SELECT * FROM {table} WHERE id=?", id) if re.fullmatch(r"[0-9a-f]{32}", id) else None
        if not found:
            raise HTTPException(404, "找不到，可能已经删除")
        return found

    def touch(record: str) -> None:
        db.all("UPDATE pets SET updated=? WHERE id=(SELECT pet FROM records WHERE id=?)", time.time(), record)

    def erase(media: list[dict], runs: list[dict], statement: str, id: str) -> None:
        """先删记录再删文件，中途断电只会留下没用的文件。"""
        names = [run["id"] for run in runs]
        db.all(statement, id)
        processor.cancel(names)
        files.remove(media, names)

    # 登录和状态 -----------------------------------------------------------
    @app.get("/api/session")
    def session(request: Request) -> dict:
        return {"service": "pet-studio", "needsKey": bool(config.key) and not signed_in(request)}

    @app.post("/api/session", status_code=204)
    def sign_in(response: Response, key: str = Body(embed=True)) -> None:
        now = time.time()
        failures[:] = [t for t in failures if t > now - 60]
        if len(failures) >= 10:
            raise HTTPException(429, "试错太多次，请一分钟后再试")
        if not config.key or not hmac.compare_digest(key.encode(), config.key.encode()):
            failures.append(now)
            raise HTTPException(401, "口令不对")
        response.set_cookie(COOKIE, token, max_age=30 * 86400, httponly=True, samesite="strict")

    @app.get("/api/options", dependencies=guard)
    def options() -> dict:
        return {
            "dimensions": [{"name": name, "label": d.label, "low": d.low, "high": d.high, "estimated": d.estimated, "hint": d.hint} for name, d in DIMENSIONS.items()],
            "species": SPECIES, "sexes": SEXES, "coats": {name: coat[0] for name, coat in COATS.items()}, "methods": METHODS,
            "furs": {name: fur[0] for name, fur in FURS.items()}, "breeds": [{"name": b.name, "species": b.species, "coat": b.coat} for b in breeds()], "recognises": processor.recogniser() is not None,
            "maxFileBytes": config.max_file_bytes, "missing": {"side": processor.missing("side"), "scan": processor.missing("scan")}, "data": str(config.data),
        }

    # 档案和记录 -----------------------------------------------------------
    @app.get("/api/pets", dependencies=guard)
    def pets() -> list[dict]:
        return library.pets()

    @app.post("/api/pets", dependencies=guard, status_code=201)
    def create_pet(values: dict = Body()) -> dict:
        return library.pet(library.create_pet(values))

    @app.get("/api/pets/{id}", dependencies=guard)
    def pet(id: str) -> dict:
        find("pets", id)
        return library.pet(id)

    @app.patch("/api/pets/{id}", dependencies=guard)
    def change_pet(id: str, values: dict = Body()) -> dict:
        before = find("pets", id)["species"]
        library.change_pet(id, values)
        # 猫和狗按不同的体型比例量，改了物种要重新量。
        if values.get("species", before) != before:
            for media in db.all("SELECT media.* FROM media JOIN records ON records.id=media.record WHERE pet=?", id):
                processor.redo(media)
        return library.pet(id)

    @app.delete("/api/pets/{id}", dependencies=guard, status_code=204)
    def delete_pet(id: str) -> None:
        find("pets", id)
        media = db.all("SELECT media.* FROM media JOIN records ON records.id=media.record WHERE pet=?", id)
        erase(media, db.all("SELECT runs.id FROM runs JOIN records ON records.id=runs.record WHERE pet=?", id), "DELETE FROM pets WHERE id=?", id)

    @app.post("/api/pets/{id}/records", dependencies=guard, status_code=201)
    def create_record(id: str, values: dict = Body()) -> dict:
        find("pets", id)
        touch(library.create_record(id, values))
        return library.pet(id)

    @app.patch("/api/records/{id}", dependencies=guard)
    def change_record(id: str, values: dict = Body()) -> dict:
        record, sizes = find("records", id), values.pop("measurements", None)
        fields, sizes = clean_record(values), clean_measurements(sizes) if sizes is not None else {}
        with db.transaction():
            db.change("records", id, **fields)
            db.set_measurements(id, sizes)
            touch(id)
        library.refresh_fit()
        return library.pet(record["pet"])

    @app.delete("/api/records/{id}", dependencies=guard)
    def delete_record(id: str) -> dict:
        record = find("records", id)
        if db.one("SELECT COUNT(*) n FROM records WHERE pet=?", record["pet"])["n"] < 2:
            raise HTTPException(409, "每份档案至少保留一条记录")
        erase(db.all("SELECT * FROM media WHERE record=?", id), db.all("SELECT id FROM runs WHERE record=?", id), "DELETE FROM records WHERE id=?", id)
        return library.pet(record["pet"])

    # 素材 -----------------------------------------------------------------
    @app.put("/api/records/{id}/media", dependencies=guard, status_code=201)
    async def upload(id: str, name: str, request: Request, view: Literal["", "side", "top"] = "") -> dict:
        find("records", id)
        suffix = Path(name).suffix.lower()
        kind = "photo" if suffix in PHOTOS else "video" if suffix in VIDEOS else None
        if not kind:
            raise HTTPException(415, "只支持 JPG、PNG、WebP、HEIC 照片和 MP4、MOV、WebM 视频")
        if kind == "video":
            view = ""
        elif not view and "俯拍" in name:
            view = "top"
        media, digest, size = new_id(), hashlib.sha256(), 0
        # 后缀来自固定的列表，文件名由服务决定。
        part = files.temporary(f"{media}{suffix}")
        try:
            with part.open("wb") as file:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > config.max_file_bytes:
                        raise HTTPException(413, f"单个文件不能超过 {config.max_file_bytes // 1024 // 1024} MB")
                    digest.update(chunk)
                    file.write(chunk)
            if not size:
                raise HTTPException(400, "文件是空的")
            return await run_in_threadpool(store, id, media, kind, Path(name).name[:200], view, suffix, digest.hexdigest(), size, part)
        finally:
            part.unlink(missing_ok=True)

    def store(record: str, id: str, kind: str, name: str, view: str, suffix: str, sha256: str, size: int, part: Path) -> dict:
        twin = db.one("SELECT id FROM media WHERE record=? AND sha256=?", record, sha256)
        if twin:
            return {"id": twin["id"], "duplicate": True}
        row = {"id": id, "record": record, "kind": kind, "name": name, "view": view, "suffix": suffix, "sha256": sha256, "bytes": size, "created": time.time()}
        folder = files.derived(id)
        try:
            if kind == "photo":
                save_photo(open_photo(part), folder)
            else:
                shots = grab(part, files.temporary(id), check_video(part), 3, 960)
                if shots:
                    folder.mkdir(parents=True)
                    save_thumb(open_photo(shots[len(shots) // 2]), folder)
            part.replace(files.original(row))
            with db.transaction():
                if not db.one("SELECT id FROM records WHERE id=?", record):
                    raise UserError("这条记录已经删除。")
                db.insert("media", **row)
                processor.add_media(row)
                touch(record)
        except BaseException:
            files.remove([row], [])
            raise
        finally:
            for path in files.temporary(id).glob("*"):
                path.unlink()
            if files.temporary(id).exists():
                files.temporary(id).rmdir()
        return {"id": id, "duplicate": False}

    @app.delete("/api/media/{id}", dependencies=guard, status_code=204)
    def delete_media(id: str) -> None:
        media = find("media", id)
        erase([media], db.all("SELECT id FROM runs WHERE media=?", id), "DELETE FROM media WHERE id=?", id)
        touch(media["record"])

    @app.get("/api/media/{id}/original", dependencies=guard)
    def original(id: str) -> FileResponse:
        media = find("media", id)
        return FileResponse(files.original(media), filename=media["name"], content_disposition_type="attachment")

    @app.get("/api/files/{id}/{name}", dependencies=guard)
    def served(id: str, name: str) -> FileResponse:
        path = files.derived(id) / name
        if not re.fullmatch(r"[0-9a-f]{32}", id) or name not in SERVED or not path.is_file():
            raise HTTPException(404, "还没有这个文件")
        return FileResponse(path, headers={"cache-control": "private, no-cache", "x-content-type-options": "nosniff"})

    @app.patch("/api/media/{id}", dependencies=guard, status_code=204)
    def turn(id: str, view: Literal["side", "top"] = Body(embed=True)) -> None:
        """平台认错了拍摄方向时由人来定，再按新的方向重新识别。"""
        media = find("media", id)
        if media["kind"] != "photo":
            raise UserError("只有照片可以改拍摄方向。")
        db.change("media", id, view=view, points=None)
        processor.redo(find("media", id))
        touch(media["record"])

    @app.put("/api/media/{id}/points", dependencies=guard)
    def mark(id: str, points: dict = Body(embed=True)) -> dict:
        """保存人工检查过的标点。自动标点原样保留，两者的差别以后可以用来训练标点模型。"""
        media = find("media", id)
        run = db.one("SELECT * FROM runs WHERE media=? AND kind='side' ORDER BY created DESC LIMIT 1", id)
        if not run or run["state"] not in ("done", "failed") or not (files.derived(id) / "image.jpg").exists():
            raise HTTPException(409, "还在处理，请稍等")
        view = media["view"] or json.loads(run["result"]).get("view", "side")
        needed, allowed = (TOP_POINTS, TOP_POINTS) if view == "top" else (POINTS, POINTS | OPTIONAL)
        try:
            clean = {name: {"x": float(p["x"]), "y": float(p["y"])} for name, p in points.items() if name in allowed and p}
        except (KeyError, TypeError, ValueError):
            raise UserError("标点格式不对。") from None
        if not needed <= clean.keys():
            raise UserError("还有点没有标完。")
        if ("cardA" in clean) != ("cardB" in clean):
            raise UserError("卡片要标长边的两端。")
        if not all(0 <= v < 1e5 for p in clean.values() for v in p.values()):
            raise UserError("标点超出了画面。")
        marked = {"points": clean, "saved": time.time()}
        result = {k: v for k, v in json.loads(run["result"]).items() if k not in ("raw", "card", "view", "share")} | processor.from_points(marked, view, processor.species(media["record"]))
        if view == "top" and not top.WIDE[0] <= result["share"] <= top.WIDE[1]:
            raise UserError("标点的位置不对。胸部两侧要点在身体的左右边缘，颈根和尾根要在背的两头。")
        if view == "side" and min(result["raw"].get(name) or 0 for name in ("back", "height", "chest", "neck")) <= 0:
            raise UserError("标点的位置不对，请检查上下和前后有没有点反。")
        with db.transaction():
            db.change("media", id, points=json.dumps(marked), view=view)
            db.change("runs", run["id"], state="done", error="", result=json.dumps(result, ensure_ascii=False))
        library.refresh_fit()
        return {k: v for k, v in result.items() if k != "look"}

    @app.delete("/api/media/{id}/points", dependencies=guard, status_code=204)
    def unmark(id: str) -> None:
        media = find("media", id)
        db.change("media", id, points=None)
        processor.redo({**media, "points": None, "kind": "photo"})

    @app.post("/api/media/{id}/redo", dependencies=guard, status_code=204)
    def redo(id: str) -> None:
        processor.redo(find("media", id))

    @app.post("/api/records/{id}/reconstruct", dependencies=guard, status_code=204)
    def reconstruct(id: str, once: bool = False) -> None:
        find("records", id)
        # once 是上传后顺便试一次：照片不够或已经做过就算了，不当成错误。
        if once and (len(processor.photos(id)) < SET_PHOTOS or db.one("SELECT id FROM runs WHERE record=? AND kind='scan'", id)):
            return
        processor.add_photo_set(id)

    # 参考数据 -------------------------------------------------------------
    @app.get("/api/references", dependencies=guard)
    def reference_list() -> dict:
        return {"kinds": references.KINDS, "sizes": references.SIZES, "items": references.listing(db, files)}

    def reference(id: str) -> dict[str, Any]:
        found = db.one("SELECT * FROM refs WHERE id=?", id)
        if not found:
            raise HTTPException(404, "没有这条参考数据")
        return found

    @app.post("/api/references/{id}/image", dependencies=guard, status_code=204)
    def reference_download(id: str) -> None:
        references.save_picture(files, reference(id))

    @app.get("/api/references/{id}/image", dependencies=guard)
    def reference_image(id: str) -> FileResponse:
        path = references.picture(files, reference(id)["id"])
        if not path.exists():
            raise HTTPException(404, "图片还没有下载")
        return FileResponse(path, headers={"cache-control": "private, max-age=86400", "x-content-type-options": "nosniff"})

    @app.get("/api/references.csv", dependencies=guard)
    def reference_csv() -> Response:
        return sheet(exchange.write(references.export_rows(db)), "pet-references.csv")

    # 修正、导入和导出 -----------------------------------------------------
    @app.get("/api/calibration", dependencies=guard)
    def calibration() -> dict:
        return library.calibration()

    @app.post("/api/calibration", dependencies=guard)
    def adopt() -> dict:
        library.adopt()
        return library.calibration()

    @app.post("/api/calibration/{version}/activate", dependencies=guard)
    def activate(version: int) -> dict:
        library.activate(version)
        # 自己选了版本，就不要再被自动换掉。
        library.set_automatic(False)
        return library.calibration()

    @app.put("/api/calibration/automatic", dependencies=guard)
    def automatic(on: bool = Body(embed=True)) -> dict:
        library.set_automatic(on)
        library.refresh_fit()
        return library.calibration()

    # 尺码 -----------------------------------------------------------------
    @app.get("/api/charts", dependencies=guard)
    def charts() -> dict:
        return sizing.charts(db)

    @app.put("/api/charts", dependencies=guard)
    def save_charts(charts: list = Body(embed=True)) -> dict:
        sizing.save(db, charts)
        return sizing.charts(db)

    @app.delete("/api/charts", dependencies=guard)
    def reset_charts() -> dict:
        sizing.reset(db)
        return sizing.charts(db)

    @app.get("/api/ruler.pdf", dependencies=guard)
    def ruler() -> Response:
        return Response(ruler_sheet(), media_type="application/pdf", headers={"content-disposition": 'inline; filename="ruler.pdf"'})

    def sheet(rows: str, name: str) -> Response:
        return Response(rows, media_type="text/csv; charset=utf-8", headers={"content-disposition": f'attachment; filename="{name}"'})

    @app.get("/api/template.csv", dependencies=guard)
    def template() -> Response:
        return sheet(exchange.template(), "pet-template.csv")

    @app.get("/api/export.csv", dependencies=guard)
    def export_csv() -> Response:
        return sheet(exchange.write(exchange.export_rows(library, False)), "pet-measurements.csv")

    @app.get("/api/export.zip", dependencies=guard)
    def export_zip() -> FileResponse:
        path = files.temporary(f"{new_id()}.zip")
        exchange.export_zip(library, files, path)
        return FileResponse(path, filename="pet-dataset.zip", background=BackgroundTask(path.unlink, missing_ok=True))

    @app.post("/api/import", dependencies=guard)
    async def import_csv(request: Request) -> dict:
        data = b""
        async for chunk in request.stream():
            data += chunk
            if len(data) > 5_000_000:
                raise HTTPException(413, "表格不能超过 5 MB")
        return await run_in_threadpool(exchange.import_csv, library, data)

    if web.is_dir():
        app.mount("/", StaticFiles(directory=web, html=True))
    app.state.processor, app.state.library = processor, library
    return app
