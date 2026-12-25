import io
import json
import re
import sqlite3
import time
import zipfile
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from petfit.config import Config
from petfit.studio import calibrate, exchange, references
from petfit.studio.app import create_app
from petfit.studio.db import SCHEMA, Database
from petfit.studio.jobs import Processor
from petfit.studio.measure import Measurer, estimates
from petfit.studio.names import COATS

HEAD = {"x-petfit": "1"}
POINTS = {"neckBase": (80, 20), "tailBase": (20, 20), "chestTop": (65, 20), "chestBottom": (65, 45), "neckTop": (85, 10), "neckBottom": (92, 24), "ground": (60, 75), "belly": (44, 40)}
RAW = {"back": 60.0, "height": 55.0, "chest": 70.0, "neck": 45.0, "waist": 60.0, "depth": 25.0}


def dots(points=POINTS):
    return {name: {"x": x, "y": y} for name, (x, y) in points.items()}


class Segmenter:
    def mask(self, rgb):
        # 纯黑的画面当作没有狗。
        return np.full(rgb.shape[:2], 255, np.uint8) if rgb.max() > 40 else None


class FakeProcessor(Processor):
    def missing(self, kind):
        return ["COLMAP"] if kind == "scan" else []

    def segmenter(self, lane):
        return Segmenter()


def ask(self, **request):
    if request["kind"] == "side":
        return [{"landmarks": {"points": dots(), "sideOn": True}, "raw": RAW, "trusted": True} for _ in request["masks"]]
    return {**RAW, "chest": 80.0}


@pytest.fixture
def make(tmp_path, monkeypatch):
    monkeypatch.setattr(Measurer, "ask", ask)
    none = tmp_path / "none"

    def build(**extra):
        config = Config(data=tmp_path / "数据", colmap=none, brush=none, model=none, splat_transform=none, web=none, gpu=False, **{"key": "", "max_file_bytes": 200_000, **extra})
        return TestClient(create_app(config, none, none, FakeProcessor), base_url="http://localhost", client=("127.0.0.1", 1), headers=HEAD)
    return build


@pytest.fixture
def client(make):
    with make() as client:
        yield client


def picture(colour=(200, 120, 60), size=(300, 200), kind="JPEG", **options):
    out = io.BytesIO()
    Image.new("RGB", size, colour).save(out, kind, **options)
    return out.getvalue()


def add(client, code="旺财", **values):
    pet = client.post("/api/pets", json={"code": code, **values})
    assert pet.status_code == 201, pet.text
    return pet.json()


def put(client, record, data, name="a.jpg"):
    return client.put(f"/api/records/{record}/media", params={"name": name}, content=data)


def settle(client, pet):
    for _ in range(300):
        found = client.get(f"/api/pets/{pet}").json()
        if all(run["state"] in ("done", "failed") or run["kind"] == "scan" for record in found["records"] for run in record["runs"]):
            return found
        time.sleep(0.02)
    raise AssertionError(found)


def test_photo_becomes_centimetres_after_tape(client):
    pet = add(client, coat="short")
    record = pet["records"][0]["id"]
    assert put(client, record, picture()).status_code == 201
    found = settle(client, pet["id"])["records"][0]
    assert found["runs"][0]["result"]["raw"] == RAW
    # 没有任何真实长度时不给厘米数。
    assert found["estimates"]["best"] == {}
    client.patch(f"/api/records/{record}", json={"measurements": {"back": [30, 30]}})
    best = client.get(f"/api/pets/{pet['id']}").json()["records"][0]["estimates"]
    assert best["scale"] == {"photo": "back"}
    assert "back" not in best["best"]
    assert best["best"]["chest"]["outer"] == 35
    assert best["best"]["chest"]["value"] == pytest.approx(35 - 2 * np.pi * COATS["short"][1], abs=0.01)


def test_files_are_private_and_removed(client, tmp_path):
    pet = add(client)
    record = pet["records"][0]["id"]
    exif = Image.Exif()
    exif.get_ifd(0x8825)[1] = "N"
    media = put(client, record, picture(exif=exif)).json()["id"]
    assert put(client, record, picture(exif=exif)).json() == {"id": media, "duplicate": True}
    settle(client, pet["id"])
    shown = Image.open(io.BytesIO(client.get(f"/api/files/{media}/image.jpg").content))
    assert not shown.getexif().get_ifd(0x8825)
    assert client.get(f"/api/files/{media}/mask.png").status_code == 200
    assert client.get(f"/api/files/{media}/library.sqlite").status_code == 404
    assert client.get(f"/api/files/..%2f..%2f/library.sqlite").status_code == 404
    assert client.delete(f"/api/pets/{pet['id']}").status_code == 204
    left = [p for name in ("media", "derived", "tmp") for p in (tmp_path / "数据" / name).iterdir()]
    assert left == []


def test_rotation_and_bad_files(client):
    pet = add(client)
    record = pet["records"][0]["id"]
    exif = Image.Exif()
    exif[0x0112] = 6
    media = put(client, record, picture(exif=exif)).json()["id"]
    assert Image.open(io.BytesIO(client.get(f"/api/files/{media}/image.jpg").content)).size == (200, 300)
    assert put(client, record, picture(kind="HEIF"), "b.HEIC").status_code == 201
    assert put(client, record, b"not a photo").status_code == 400
    assert put(client, record, b"x", "a.sh").status_code == 415
    assert put(client, record, b"").status_code == 400
    assert put(client, record, b"x" * 200_001).status_code == 413
    assert len(client.get(f"/api/pets/{pet['id']}").json()["records"][0]["media"]) == 2


def test_no_pet_in_photo_is_kept_and_can_be_marked(client):
    pet = add(client)
    record = pet["records"][0]["id"]
    media = put(client, record, picture((0, 0, 0))).json()["id"]
    run = settle(client, pet["id"])["records"][0]["runs"][0]
    assert run["state"] == "done" and "raw" not in run["result"] and "没有认出" in run["result"]["note"]
    assert client.put(f"/api/media/{media}/points", json={"points": {"neckBase": {"x": 1, "y": 2}}}).status_code == 400
    marked = {**dots(), "cardA": {"x": 0, "y": 0}, "cardB": {"x": 3, "y": 4}}
    result = client.put(f"/api/media/{media}/points", json={"points": marked}).json()
    assert result["raw"]["chest"] == 80 and result["card"] == 5
    found = client.get(f"/api/pets/{pet['id']}").json()["records"][0]
    assert found["estimates"]["scale"] == {"photo": "card"}
    assert found["estimates"]["best"]["chest"]["outer"] == round(80 * 8.56 / 5, 2)


def test_marks_survive_redo(client):
    pet = add(client)
    media = put(client, pet["records"][0]["id"], picture()).json()["id"]
    settle(client, pet["id"])
    client.put(f"/api/media/{media}/points", json={"points": dots()})
    client.post(f"/api/media/{media}/redo")
    record = settle(client, pet["id"])["records"][0]
    assert record["runs"][0]["result"]["raw"]["chest"] == 80 and record["media"][0]["points"]
    # 自动标点仍在，用来和人工标点对照。
    assert record["runs"][0]["result"]["auto"]["points"]
    client.delete(f"/api/media/{media}/points")
    assert settle(client, pet["id"])["records"][0]["runs"][0]["result"]["raw"] == RAW


def test_input_checks(client):
    pet = add(client)
    record = pet["records"][0]["id"]
    assert client.post("/api/pets", json={"code": "旺财"}).status_code == 400
    assert client.post("/api/pets", json={"code": " "}).status_code == 400
    assert client.post("/api/pets", json={"code": "b", "species": "bird"}).status_code == 400
    assert "合理范围" in client.patch(f"/api/records/{record}", json={"measurements": {"chest": [540]}}).json()["detail"]
    assert client.patch(f"/api/records/{record}", json={"date": "2026-02-30"}).status_code == 400
    assert client.patch(f"/api/records/{record}", json={"pet": "x"}).status_code == 400
    assert client.delete(f"/api/records/{record}").status_code == 409
    assert any("填反" in w for w in client.patch(f"/api/records/{record}", json={"measurements": {"chest": [30], "neck": [50]}}).json()["records"][0]["warnings"])


def test_only_this_computer_without_key(make):
    with make() as client:
        assert client.get("/api/pets").status_code == 200
        assert client.get("/api/pets", headers={"host": "evil.example"}).status_code == 403
        assert client.post("/api/pets", json={"code": "a"}, headers={"x-petfit": ""}).status_code == 403
        assert client.get("/api/pets", headers={"x-forwarded-for": "1.2.3.4"}).status_code == 403


def test_key_sign_in(make):
    with make(key="长口令") as client:
        assert client.get("/api/pets").status_code == 401
        assert client.get("/api/session").json()["needsKey"] is True
        assert client.post("/api/session", json={"key": "错"}).status_code == 401
        assert client.post("/api/session", json={"key": "长口令"}).status_code == 204
        assert client.get("/api/pets").status_code == 200
        client.cookies.clear()
        for _ in range(12):
            last = client.post("/api/session", json={"key": "错"}).status_code
        assert last == 429


def test_table_import_is_all_or_nothing_and_round_trips(client):
    head = "编号,物种,毛型,日期,体重(公斤),背长(厘米),胸围(厘米)\n"
    bad = client.post("/api/import", content=(head + "豆豆,狗,短毛,2026-01-02,9.5,38,54 55\n咪咪,猫,短毛,2026-01-02,4,32,900\n").encode())
    assert bad.status_code == 400 and "第 3 行" in bad.json()["detail"]
    assert client.get("/api/pets").json() == []
    # Excel 在中文系统上默认存成 GBK。
    good = (head + "豆豆,狗,短毛,2026/1/2,9.5,38,54 55\n咪咪,猫,短毛,2026-01-02,4,32,34\n").encode("gbk")
    assert client.post("/api/import", content=good).json() == {"pets": 2, "records": 2, "updated": 0}
    out = client.get("/api/export.csv").content
    assert client.post("/api/import", content=out).json() == {"pets": 0, "records": 2, "updated": 2}
    assert client.get("/api/export.csv").content == out
    dog = next(p for p in client.get("/api/pets").json() if p["code"] == "豆豆")
    assert client.get(f"/api/pets/{dog['id']}").json()["records"][0]["measurements"] == {"back": [38], "chest": [54, 55]}
    assert exchange.safe("=1+1") == "'=1+1"
    assert client.post("/api/import", content=client.get("/api/template.csv").content).json()["pets"] == 0


def test_dataset_export(client):
    pet = add(client)
    media = put(client, pet["records"][0]["id"], picture()).json()["id"]
    settle(client, pet["id"])
    archive = zipfile.ZipFile(io.BytesIO(client.get("/api/export.zip").content))
    assert {f"files/{media}/image.jpg", f"files/{media}/mask.png", "data.json", "measurements.csv"} <= set(archive.namelist())
    assert json.loads(archive.read("data.json"))["pets"][0]["code"] == "旺财"


def test_photo_set_needs_enough_photos(client):
    pet = add(client)
    record = pet["records"][0]["id"]
    assert "20 张" in client.post(f"/api/records/{record}/reconstruct").json()["detail"]
    for i in range(20):
        put(client, record, picture((200, i * 9, 60)))
    assert client.post(f"/api/records/{record}/reconstruct").status_code == 204
    runs = [run for run in settle(client, pet["id"])["records"][0]["runs"] if run["kind"] == "scan"]
    # 重建程序没装好时排队等着，不算失败。
    assert [run["state"] for run in runs] == ["queued"]


def test_restart_continues(tmp_path):
    db = Database(tmp_path / "a.sqlite")
    db.insert("pets", id="p", code="a", species="dog", coat="short", created=0, updated=0)
    db.insert("records", id="r", pet="p", date="2026-01-01", created=0)
    run = db.queue("r", "side", None)
    assert db.take("side")["id"] == run and db.take("side") is None
    db.close()
    assert Database(tmp_path / "a.sqlite").take("side")["id"] == run


# 修正模型 -----------------------------------------------------------------
def herd(count, k=1.1, loft=0.9, noise=0.01, seed=1, species="dog"):
    """已知答案的模拟数据：真实的 k 和毛厚都和初始值不同。"""
    rng, out = np.random.default_rng(seed), []
    for i in range(count):
        coat = ["short", "double"][i % 2]
        size = rng.uniform(0.6, 1.6)
        for name, base in (("chest", 55), ("neck", 35), ("waist", 45)):
            outer = base * size
            tape = k * outer - 2 * np.pi * (loft if coat == "double" else 0.3) + rng.normal(0, noise * outer)
            out.append(calibrate.Sample(f"{species}{i}", str(i), f"r{i}", species, coat, "photo", name, outer, tape))
    return out


def test_fit_learns_from_enough_pets():
    samples = herd(30)
    report = calibrate.evaluate(samples, calibrate.Fit.default(), set())
    assert report["percent"]["retrained"] < 0.4 * report["percent"]["plain"]
    fit = calibrate.train(samples)
    values = dict(zip(fit.keys, fit.mean))
    assert values["k/dog/photo/chest"] == pytest.approx(1.1, abs=0.03)
    assert values["loft/dog/double"] == pytest.approx(0.9, abs=0.3)
    # 数据多了，给出的误差范围也应变小。
    assert fit.predict("dog", "photo", "chest", "double", 55)[1] < calibrate.Fit.default().predict("dog", "photo", "chest", "double", 55)[1]


def test_few_or_wrong_values_do_not_break_it():
    fit = calibrate.train(herd(1)[:1])
    assert 40 < fit.predict("dog", "photo", "neck", "short", 55)[0] < 65
    assert fit.predict("cat", "scan", "chest", "long", 40) == calibrate.Fit.default().predict("cat", "scan", "chest", "long", 40) or fit.noise["scan"] == calibrate.NOISE["scan"]


def test_cats_and_dogs_are_separate():
    fit = calibrate.train(herd(20) + herd(20, k=0.9, species="cat", seed=2))
    values = dict(zip(fit.keys, fit.mean))
    assert values["k/dog/photo/chest"] > 1.03 and values["k/cat/photo/chest"] < 0.97


def test_held_out_never_sees_the_pet():
    samples = herd(6)
    system = calibrate.System(samples, calibrate.NOISE)
    others = [s for s in samples if s.pet != "dog0"]
    fit = calibrate.System(others, calibrate.NOISE).fit()
    expected = [fit.predict(s.species, s.method, s.name, s.coat, s.outer)[0] for s in samples if s.pet == "dog0"]
    assert system.held_out()[: len(expected)] == pytest.approx(expected)


def test_fit_round_trip():
    fit = calibrate.train(herd(4))
    again = calibrate.Fit.from_json(json.loads(json.dumps(fit.to_json())))
    assert again.predict("dog", "photo", "chest", "short", 50) == fit.predict("dog", "photo", "chest", "short", 50)


def test_adopt_and_go_back(client):
    assert client.post("/api/calibration").status_code == 400
    for i in range(4):
        pet = add(client, f"狗{i}")
        record = pet["records"][0]["id"]
        media = put(client, record, picture((200, i * 20, 9))).json()["id"]
        client.patch(f"/api/records/{record}", json={"measurements": {"back": [30], "chest": [40]}})
        settle(client, pet["id"])
        # 没确认标点之前不参与修正。
        assert client.get("/api/calibration").json()["pets"] == i
        client.put(f"/api/media/{media}/points", json={"points": dots()})
    before = client.get("/api/calibration").json()
    assert before["pets"] == 4 and before["active"] is None and before["percent"]["fresh"] is None
    after = client.post("/api/calibration").json()
    assert after["versions"][0]["active"] and after["newPets"] == 0 and after["percent"]["fresh"] is None
    value = lambda: client.get(f"/api/pets/{pet['id']}").json()["records"][0]["estimates"]["best"]["chest"]["value"]
    corrected = value()
    client.post("/api/calibration/0/activate")
    assert abs(corrected - 40) < abs(value() - 40)
    # 不计入修正的记录不参与。
    client.patch(f"/api/records/{record}", json={"include": False})
    assert client.get("/api/calibration").json()["pets"] == 3


def test_median_of_several_photos():
    runs = [{"state": "done", "kind": "side", "result": {"raw": {"back": 10, "chest": c}}} for c in (15, 16, 40)]
    found = estimates(runs, {"back": [10]}, "dog", "short", calibrate.Fit.default())
    assert found["best"]["chest"]["outer"] == 16


def test_same_coat_values_as_the_web_app():
    text = (Path(__file__).parents[2] / "core/coat.ts").read_text()
    for name, (label, loft, sigma) in COATS.items():
        row = re.search(rf'{name}: \{{ label: "(.+?)".*?loft: ([\d.]+), loftSigma: ([\d.]+)', text)
        assert (row[1], float(row[2]), float(row[3])) == (label, loft, sigma)


def test_changing_species_measures_again(client, monkeypatch):
    asked = []
    monkeypatch.setattr(Measurer, "ask", lambda self, **request: asked.append((request["kind"], request["species"])) or ask(self, **request))
    pet = add(client)
    put(client, pet["records"][0]["id"], picture())
    settle(client, pet["id"])
    changed = client.patch(f"/api/pets/{pet['id']}", json={"species": "cat"})
    assert changed.status_code == 200 and changed.json()["species"] == "cat"
    assert settle(client, pet["id"])["records"][0]["runs"][0]["state"] == "done"
    assert asked == [("side", "dog"), ("side", "cat")]


def test_references_are_kept_apart(client, tmp_path, monkeypatch):
    data = client.get("/api/references").json()
    items = {item["id"]: item for item in data["items"]}
    assert len(items) == len(references.read_catalogue()) > 100
    for item in items.values():
        assert item["kind"] in data["kinds"] and item["species"] in ("dog", "cat") and item["sizes"]
        assert item["page"].startswith("https://") and (not item["image"] or item["image"].startswith("https://"))
        assert item["points"] is None or {"neckBase", "tailBase", "chestTop", "chestBottom", "neckTop", "neckBottom", "belly", "ground"} == item["points"].keys() and item["sizes"]["back"]
    # 不算进档案，也不参与修正。
    assert client.get("/api/pets").json() == [] and client.get("/api/calibration").json()["count"] == 0
    asked = []
    monkeypatch.setattr(references, "fetch", lambda url: asked.append(url) or picture())
    assert client.get("/api/references/ddog-ares/image").status_code == 404
    for _ in range(2):
        assert client.post("/api/references/ddog-ares/image").status_code == 204
    assert asked == [items["ddog-ares"]["image"]]
    assert client.get("/api/references/ddog-ares/image").headers["content-type"] == "image/jpeg"
    assert client.post("/api/references/nothing/image").status_code == 404
    assert client.post("/api/references/mm-siamese/image").status_code == 400
    monkeypatch.setattr(references, "fetch", lambda url: b"<html>")
    assert client.post("/api/references/ddog-casper/image").status_code == 400
    assert client.get("/api/references.csv").text.count("\n") == len(items) + 1
    assert "references.csv" in zipfile.ZipFile(io.BytesIO(client.get("/api/export.zip").content)).namelist()


def test_first_version_database_is_upgraded(tmp_path):
    path = tmp_path / "old.sqlite"
    old = sqlite3.connect(path)
    old.executescript(f"{SCHEMA}PRAGMA user_version=1;")
    old.execute("INSERT INTO pets VALUES ('a','旺财','dog','','','','short','',1,1)")
    old.commit()
    old.close()
    db = Database(path)
    references.sync(db)
    references.sync(db)
    assert db.one("SELECT code FROM pets")["code"] == "旺财" and db.one("SELECT COUNT(*) n FROM refs")["n"] == len(references.read_catalogue())
    db.close()
