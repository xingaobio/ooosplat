import threading
import time
from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from petfit.app import create_app
from petfit.config import Config
from petfit.pipeline import Cancelled, Pipeline, UserError
from petfit.store import Store
from petfit.worker import Worker


class FakePipeline:
    """看上传的内容决定结果，不跑真正的重建。"""

    def __init__(self, cancel):
        self.cancel = cancel

    def run(self, uploads, work, out):
        text = next(uploads.iterdir()).read_bytes()
        work.mkdir()
        if text == b"wait":
            self.cancel.wait(10)
            raise Cancelled
        if text == b"bad":
            raise UserError("画面太糊")
        if text == b"crash":
            (work / "train.log").write_text("secret path")
            raise RuntimeError("secret path")
        out.mkdir()
        (out / "model.sog").write_bytes(b"model")
        return {"model": "model.sog"}


class FakeWorker(Worker):
    def pipeline(self, job, cancel):
        return FakePipeline(cancel)


@pytest.fixture
def config(tmp_path):
    present = tmp_path / "present"
    present.touch()
    return Config(data=tmp_path / "data", colmap=present, brush=present, model=present, splat_transform=tmp_path / "none", web=tmp_path / "none", key="k", gpu=False, max_file_bytes=1000, max_waiting=2)


@pytest.fixture
def client(config):
    with TestClient(create_app(config, FakeWorker), headers={"authorization": "Bearer k"}) as client:
        yield client


def send(client, content=b"ok", name="a.mp4"):
    job = client.post("/api/jobs").json()["id"]
    assert client.put(f"/api/jobs/{job}/files/0", params={"name": name}, content=content).status_code == 204
    client.post(f"/api/jobs/{job}/start").raise_for_status()
    return job


def wait(client, job, *states):
    for _ in range(300):
        found = client.get(f"/api/jobs/{job}").json()
        if found["state"] in states:
            return found
        time.sleep(0.02)
    raise AssertionError(found)


def test_whole_job(client, config):
    job = send(client)
    assert wait(client, job, "done", "failed")["state"] == "done"
    assert client.get(f"/api/jobs/{job}/model").content == b"model"
    folder = config.data / "jobs" / job
    # 状态先更新，随后才清理素材。
    for _ in range(100):
        if not (folder / "uploads").exists():
            break
        time.sleep(0.02)
    assert [p.name for p in folder.iterdir()] == ["out"]
    assert client.delete(f"/api/jobs/{job}").status_code == 204
    assert client.get(f"/api/jobs/{job}").status_code == 404
    assert not folder.exists()


def test_failures_do_not_leak_details(client):
    assert wait(client, send(client, b"bad"), "failed")["error"] == "画面太糊"
    assert "secret" not in wait(client, send(client, b"crash"), "failed")["error"]


def test_delete_running_job_removes_files(client, config):
    job = send(client, b"wait")
    wait(client, job, "running")
    client.delete(f"/api/jobs/{job}")
    for _ in range(200):
        if not (config.data / "jobs" / job).exists():
            break
        time.sleep(0.02)
    assert not (config.data / "jobs" / job).exists()
    assert wait(client, send(client), "done")


def test_upload_limits(client):
    job = client.post("/api/jobs").json()["id"]
    url = f"/api/jobs/{job}/files/0"
    assert client.put(url, params={"name": "a.mp4"}, content=b"x" * 1001).status_code == 413
    assert client.put(url, params={"name": "a.sh"}, content=b"x").status_code == 415
    assert client.put(url, params={"name": "a.mp4"}, content=b"").status_code == 400
    assert client.post(f"/api/jobs/{job}/start").status_code == 400
    assert client.put(f"/api/jobs/{job}/files/999", params={"name": "a.mp4"}, content=b"x").status_code == 413
    client.post("/api/jobs")
    assert client.post("/api/jobs").status_code == 429


def test_key_required(client, config):
    assert client.post("/api/jobs", headers={"authorization": "Bearer no"}).status_code == 401
    assert client.get("/api/health").json()["needsKey"] is True
    # 没有口令时拒绝外部访问（TestClient 的来源不是本机地址）。
    with TestClient(create_app(replace(config, key="", data=config.data / "b"), FakeWorker)) as open_client:
        assert open_client.post("/api/jobs").status_code == 403


def test_bad_ids(client):
    for job in ("..", "a" * 31, "A" * 32, "0" * 32):
        assert client.get(f"/api/jobs/{job}").status_code == 404


def test_restart_requeues(tmp_path):
    store = Store(tmp_path / "a.sqlite")
    job = store.create()
    store.move(job, "queued", "uploading")
    assert store.next() == job and store.next() is None
    assert Store(tmp_path / "a.sqlite").get(job)["state"] == "queued"


def test_cancel_stops_child_process(config, tmp_path):
    cancel = threading.Event()
    pipeline = Pipeline(config, None, lambda *_: None, cancel)
    threading.Timer(0.3, cancel.set).start()
    began = time.time()
    with pytest.raises(Cancelled):
        pipeline.command(["sleep", "30"], tmp_path / "log")
    assert time.time() - began < 5


def test_too_few_photos(config, tmp_path):
    (tmp_path / "up").mkdir()
    (tmp_path / "up/0000.jpg").touch()
    with pytest.raises(UserError, match="至少 20 张"):
        Pipeline(config, None, lambda *_: None, threading.Event()).run(tmp_path / "up", tmp_path / "work", tmp_path / "out")


def test_abandoned_uploads_free_their_place(client, config):
    jobs = [client.post("/api/jobs").json()["id"] for _ in range(2)]
    assert client.post("/api/jobs").status_code == 429
    store = Store(config.data / "jobs.sqlite")
    store._run("UPDATE jobs SET updated=updated-7200")
    # 还在传的不算离开。
    assert client.put(f"/api/jobs/{jobs[1]}/files/0", params={"name": "a.mp4"}, content=b"ok").status_code == 204
    assert client.post("/api/jobs").status_code == 201
    assert client.get(f"/api/jobs/{jobs[0]}").status_code == 404
    assert not (config.data / "jobs" / jobs[0]).exists()
    assert client.post(f"/api/jobs/{jobs[1]}/start").status_code == 200
