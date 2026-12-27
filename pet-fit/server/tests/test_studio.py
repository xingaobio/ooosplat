import io
import json
import re
import sqlite3
import threading
import time
import zipfile
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from petfit.config import Config
from petfit.studio import calibrate, exchange, recognise, references, ruler, sizing, weight
from petfit.studio.breeds import breeds, find, volume
from petfit.studio.app import create_app
from petfit.studio.db import SCHEMA, VERSION, Database, InUse
from petfit.studio.jobs import Processor
from petfit.studio.measure import Measurer, estimates
from petfit.studio.names import CHEST_RATIO, COATS, FURS
from petfit.studio.outline import EYES, NECK, NOSE, TAIL, Outline, Outliner
from petfit.studio.top import find_top, measure_top, share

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

    def recogniser(self):
        return None

    def outliner(self):
        return None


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
    assert client.patch(f"/api/pets/{pet['id']}", json={"code": " "}).status_code == 400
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
    # 旧档案是人填的，不能被自动判断改掉。
    assert db.one("SELECT auto FROM pets")["auto"] == "[]" and db.one("PRAGMA user_version")["user_version"] == VERSION
    db.close()


# 自动判断和选码 -------------------------------------------------------------
def seen(*names):
    """看起来正好像这些品种的照片。"""
    table = [breed.name for breed in breeds()]
    return np.mean([recognise.load_prompts()[table.index(name)] for name in names], axis=0)


@pytest.fixture
def watching(client, monkeypatch):
    """识别模型看到什么由测试决定。"""
    looks = {"next": seen("柴犬")}

    class Eye:
        def look(self, rgb, mask):
            return looks["next"]
    monkeypatch.setattr(FakeProcessor, "recogniser", lambda self: Eye())
    return looks


def test_new_pet_fills_itself_in(client, watching):
    pet = client.post("/api/pets", json={}).json()
    assert re.fullmatch(r"\d{4}-\d\d-\d\d-01", pet["code"]) and pet["auto"] == ["species", "breed", "coat"]
    assert client.post("/api/pets", json={}).json()["code"].endswith("-02")
    watching["next"] = seen("布偶猫")
    put(client, pet["records"][0]["id"], picture())
    found = settle(client, pet["id"])
    assert (found["species"], found["breed"], found["coat"], found["unsure"]) == ("cat", "布偶猫", "long", [])
    assert "look" not in found["records"][0]["runs"][0]["result"]


def test_people_have_the_last_word(client, watching):
    pet = client.post("/api/pets", json={"code": "a"}).json()
    record = pet["records"][0]["id"]
    put(client, record, picture())
    assert settle(client, pet["id"])["breed"] == "柴犬"
    # 原样保存不算改过，改了的才固定下来。
    client.patch(f"/api/pets/{pet['id']}", json={"species": "dog", "breed": "秋田犬", "coat": "double"})
    watching["next"] = seen("金毛")
    put(client, record, picture((10, 200, 60)))
    after = settle(client, pet["id"])
    assert after["breed"] == "秋田犬" and after["auto"] == ["species", "coat"]


def test_changed_species_measures_earlier_photos_again(client, watching, monkeypatch):
    asked = []
    monkeypatch.setattr(Measurer, "ask", lambda self, **request: asked.append(request["species"]) or ask(self, **request))
    pet = client.post("/api/pets", json={}).json()
    put(client, pet["records"][0]["id"], picture())
    settle(client, pet["id"])
    watching["next"] = seen("暹罗猫") * 3
    put(client, pet["records"][0]["id"], picture((10, 200, 60)))
    found = settle(client, pet["id"])
    assert found["species"] == "cat" and asked[0] == "dog" and set(asked[1:]) == {"cat"} and len(found["records"][0]["runs"]) == 2


def test_unsure_is_left_to_people():
    guess = recognise.judge([seen("哈士奇", "阿拉斯加")])
    assert recognise.settle(guess) == {"species": "dog", "coat": "double"}
    assert {name for name, _ in guess["breeds"][:2]} == {"哈士奇", "阿拉斯加"}
    assert "species" not in recognise.settle(recognise.judge([seen("吉娃娃（短毛）", "暹罗猫")]))
    assert recognise.unpack(recognise.pack(seen("柴犬"))) == pytest.approx(seen("柴犬"), abs=1e-3)


def test_breed_names_are_found():
    assert find("金毛寻回犬", "dog", "long").name == "金毛" and find("泰迪", "dog", "curly").name == "泰迪／玩具贵宾"
    assert find("吉娃娃", "dog", "long").name == "吉娃娃（长毛）" and find("吉娃娃", "dog", "short").name == "吉娃娃（短毛）"
    assert find("", "dog", "short") is None and volume("没听过的品种", "dog", "short") == 1
    assert len({breed.name for breed in breeds()}) == len(breeds())


def test_sizes_match_the_benchmark_workbook():
    """37 只公开尺寸的真狗，期望值是“毛发影响基准”表格算出来的。"""
    rules, table = json.loads(sizing.DEFAULT.read_text()), {breed.name: breed for breed in breeds()}
    for name, neck, chest, back, harness, collar, clothes, _ in json.loads((Path(__file__).parent / "sizing_reference.json").read_text()):
        breed = table[name]
        first, second = sizing.recommend(rules, {"chest": (chest, 0), "neck": (neck, 0), "back": (back, 0)}, COATS[breed.coat][1] * breed.volume)
        assert (first["size"], second["size"]) == (harness, clothes), name
        assert {"合适": [], "偏紧": ["颈部偏紧"], "偏松": ["颈部偏松，注意防挣脱"]}[collar] == first["notes"], name


def test_sizes_follow_tape_estimate_and_season(client):
    pet = add(client, coat="long", breed="金毛")
    record = pet["records"][0]["id"]
    assert pet["records"][0]["sizes"] == []
    put(client, record, picture())
    settle(client, pet["id"])
    guessed = client.patch(f"/api/records/{record}", json={"measurements": {"back": [60]}}).json()["records"][0]["sizes"]
    # 只有照片时给范围，量了胸围就是确定的一码。
    assert guessed[0]["range"]
    taped = client.patch(f"/api/records/{record}", json={"measurements": {"chest": [70]}}).json()["records"][0]["sizes"]
    assert taped[0]["size"] == "L" and taped[0]["range"] is None
    assert client.get("/api/pets").json()[0]["sizes"] == taped
    value = lambda fur: client.patch(f"/api/records/{record}", json={"fur": fur}).json()["records"][0]["estimates"]["best"]["chest"]["value"]
    assert value("winter") < value("normal") < value("clipped")
    assert client.patch(f"/api/records/{record}", json={"fur": "x"}).status_code == 400


def test_chest_alone_is_enough(client):
    pet = add(client, coat="short")
    record = pet["records"][0]["id"]
    put(client, record, picture())
    settle(client, pet["id"])
    found = client.patch(f"/api/records/{record}", json={"measurements": {"chest": [50]}}).json()["records"][0]["estimates"]
    assert found["scale"] == {"photo": "chest"} and "chest" not in found["best"]
    assert found["best"]["back"]["value"] == pytest.approx((50 + 2 * np.pi * 0.3) / RAW["chest"] * RAW["back"], abs=0.01)
    # 用胸围换算出来的不能再拿去修正。
    assert client.get("/api/calibration").json()["count"] == 0


def test_weight_formula_comes_from_the_public_data():
    rows = weight.samples()
    assert len(rows) == 742
    scale, power = weight.fit(rows)
    assert scale == pytest.approx(weight.SCALE, abs=0.05) and power == pytest.approx(weight.POWER, abs=0.002)
    # 每次留出一个品种，用其他品种去估它。
    errors = []
    for breed in {row[1] for row in rows}:
        scale, power = weight.fit([row for row in rows if row[1] != breed])
        errors += [np.log(chest / (scale * heavy ** power)) for _, name, heavy, chest in rows if name == breed]
    assert np.sqrt(np.mean(np.square(errors))) < weight.SIGMA
    # 没有参与计算的 77 只吉尔吉斯猎犬，平均 20.94 公斤，胸围 69.3 厘米。
    assert weight.chest("dog", 20.94)[0] == pytest.approx(69.3, rel=0.03)


def test_weight_is_only_trusted_where_it_was_checked():
    sure = lambda *given: round(weight.chest(*given)[1] / weight.chest(*given)[0], 3)
    assert sure("dog", 10) == sure("dog", 10, "2025-01-01", "2026-01-01") == weight.SIGMA
    assert sure("dog", 60) == sure("dog", 10, "2025-09-01", "2026-01-01") == weight.UNSURE
    assert weight.chest("cat", 4) is None and weight.chest("dog", None) is None


def test_weight_picks_a_size_and_gives_the_photo_a_scale(client):
    pet = add(client, coat="short")
    record = pet["records"][0]["id"]
    change = lambda **values: client.patch(f"/api/records/{record}", json=values).json()["records"][0]
    chest = weight.chest("dog", 10)[0]
    # 没有照片也能选码。
    found = change(weight=10)
    assert found["estimates"]["best"]["chest"] == {"method": "weight", "outer": None, "value": round(chest, 2), "sigma": round(chest * weight.SIGMA, 2)}
    assert found["sizes"] and client.get("/api/pets").json()[0]["sizes"] == found["sizes"]
    put(client, record, picture())
    found = settle(client, pet["id"])["records"][0]["estimates"]
    assert found["scale"] == {"photo": "weight"} and set(found["methods"]["chest"]) == {"weight"}
    assert found["best"]["back"]["value"] == pytest.approx((chest + 2 * np.pi * 0.3) / RAW["chest"] * RAW["back"], abs=0.01)
    # 有了更可靠的长度就不靠体重定大小，软尺胸围也总是优先。
    found = change(measurements={"back": [30]})
    assert found["estimates"]["scale"] == {"photo": "back"} and set(found["estimates"]["methods"]["chest"]) == {"photo", "weight"}
    assert any("按体重算" in text for text in found["warnings"])
    found = change(measurements={"back": [], "chest": [50]})
    assert found["estimates"]["scale"] == {"photo": "chest"} and found["sizes"][0]["range"] is None and not found["warnings"]
    assert any("体重是否填错" in text for text in change(weight=30)["warnings"])
    assert client.get("/api/calibration").json()["count"] == 0
    # 猫还没有数据。
    client.patch(f"/api/pets/{pet['id']}", json={"species": "cat"})
    assert "weight" not in client.get(f"/api/pets/{pet['id']}").json()["records"][0]["estimates"]["methods"].get("chest", {})


def test_own_size_chart(client):
    chart = {"kind": "harness", "name": "旅行胸背", "rows": [{"size": "1", "chestLow": 30, "chestHigh": 50, "neckLow": "", "neckHigh": 40}, {"size": "2", "chestLow": 50, "chestHigh": 80, "neckLow": 30, "neckHigh": 60}]}
    assert client.get("/api/charts").json()["own"] is False
    assert client.put("/api/charts", json={"charts": [chart]}).json()["own"] is True
    pet = add(client)
    sizes = client.patch(f"/api/records/{pet['records'][0]['id']}", json={"measurements": {"chest": [55]}}).json()["records"][0]["sizes"]
    assert [(s["product"], s["size"]) for s in sizes] == [("旅行胸背", "2")]
    for bad in ([], [{**chart, "name": ""}], [{**chart, "rows": chart["rows"][::-1]}], [{**chart, "rows": [{"size": "1", "chestLow": "x", "chestHigh": 3}]}]):
        assert client.put("/api/charts", json={"charts": bad}).status_code == 400
    assert client.delete("/api/charts").json()["own"] is False


def test_printed_ruler_gives_real_size(client, monkeypatch):
    page = np.zeros((900, 1200, 3), np.uint8) + np.uint8(255)
    page[300:500, 400:600] = ruler.cv2.aruco.generateImageMarker(ruler._words, ruler.ID, 200)[..., None]
    assert ruler.find_ruler(page) == pytest.approx(200, rel=0.02)
    assert ruler.find_ruler(np.full((400, 400, 3), 128, np.uint8)) is None
    hidden = ruler.hide_ruler(np.where(page < 128, page, np.uint8(200)))
    assert ruler.find_ruler(hidden) is None and hidden.min() == 200
    # 斜着拍会让比例变错，不用。
    assert ruler.find_ruler(np.ascontiguousarray(page[:, ::2])) is None
    assert client.get("/api/ruler.pdf").content.startswith(b"%PDF")
    runs = [{"state": "done", "kind": "side", "result": {"raw": RAW, "ruler": 20.0}}, {"state": "done", "kind": "scan", "result": {"raw": {"back": 2, "chest": 3}, "method": "landmarks"}}]
    found = estimates(runs, {}, "dog", "short", calibrate.Fit.default())
    assert found["scale"] == {"photo": "ruler", "scan": "photo"} and found["methods"]["back"]["photo"]["value"] == 30
    assert found["methods"]["chest"]["scan"]["outer"] == 45


def test_fit_updates_itself_when_there_is_enough_data(client):
    def fill(numbers):
        for i in numbers:
            pet = add(client, f"狗{i}")
            record = pet["records"][0]["id"]
            media = put(client, record, picture((200, i * 9, 9))).json()["id"]
            settle(client, pet["id"])
            client.put(f"/api/media/{media}/points", json={"points": dots()})
            client.patch(f"/api/records/{record}", json={"measurements": {"back": [30], "chest": [44]}})
    fill(range(9))
    assert client.get("/api/calibration").json()["active"] is None
    fill([9])
    state = client.get("/api/calibration").json()
    assert state["active"] == 1 and state["auto"] is True
    # 自己换过版本之后就不再自动换。
    client.post("/api/calibration/0/activate")
    fill([10, 11, 12, 13])
    assert client.get("/api/calibration").json()["active"] is None
    assert client.put("/api/calibration/automatic", json={"on": True}).json()["active"] == 2


def test_joints_reach_the_measurer(make, monkeypatch):
    seen = []

    class Eyes:
        def find(self, rgb):
            return Outline(np.full(rgb.shape[:2], 255, np.uint8), np.ones((17, 3))) if rgb.max() > 40 else None

    monkeypatch.setattr(FakeProcessor, "outliner", lambda self: Eyes())
    monkeypatch.setattr(Measurer, "ask", lambda self, **request: seen.append(request) or ask(self, **request))
    with make() as client:
        pet = add(client)
        put(client, pet["records"][0]["id"], picture())
        settle(client, pet["id"])
        assert len(seen[0]["masks"][0]["joints"]) == 17


def outliner(traces, rough):
    """只换掉模型，留下挑选的规则。traces 是整张和局部各自的结果。"""
    class Rough:
        def mask(self, rgb):
            return rough

    found = object.__new__(Outliner)
    found._rough, asked = Rough(), []
    found._trace = lambda rgb, box: asked.append(box) or traces[len(asked) - 1]
    return found, asked


def outline(sure, columns):
    mask = np.zeros((100, 100), np.uint8)
    mask[:, columns] = 255
    return Outline(mask, np.full((17, 3), sure))


def test_outliner_looks_closer_only_when_something_else_is_in_the_way():
    rgb, pet = np.zeros((100, 100, 3), np.uint8), outline(0, slice(0, 40)).mask
    person, close = outline(0.2, slice(50, 100)), outline(0.9, slice(0, 40))
    found, asked = outliner([outline(0.9, slice(0, 40))], None)
    assert found.find(rgb).sure == 0.9 and len(asked) == 1
    found, asked = outliner([person, close], pet)
    assert found.find(rgb) is close and asked[1][2] <= 60
    portrait = outline(0.3, slice(0, 42))
    found, asked = outliner([portrait], pet)
    assert found.find(rgb) is portrait and len(asked) == 1
    found, asked = outliner([person], None)
    assert found.find(rgb) is None


TOP = {"neckBase": (100, 40), "tailBase": (100, 140), "chestLeft": (76, 70), "chestRight": (124, 70)}


def from_above(turn=0.0, **moved):
    """头朝上的狗，背长 100，胸宽 48。turn 是整张照片转过的角度，moved 改关节的位置。"""
    y, x = np.mgrid[:240, :240].astype(float)
    c, s = np.cos(turn), np.sin(turn)
    u, v = (x - 120) * c + (y - 120) * s, -(x - 120) * s + (y - 120) * c
    mask = np.where(((np.abs(u) < 24) & (v > -52) & (v < 52)) | (np.hypot(u, v + 72) < 18), 255, 0).astype(np.uint8)
    joints = np.zeros((17, 3))
    # 脖子和尾根故意标偏，模型对俯拍照就是这样。
    for i, (a, b) in {NECK: (-15, -50), TAIL: (12, 50), NOSE: moved.get("nose", (0, -90)), EYES[0]: moved.get("left", (-6, -76)), EYES[1]: (6, -76)}.items():
        joints[i] = (120 + a * c - b * s, 120 + a * s + b * c, 0.9)
    return mask, joints


def test_top_photo_is_recognised_from_any_direction():
    for turn in (0, 0.7, 2, 4):
        assert share(find_top(*from_above(turn))) == pytest.approx(0.48, abs=0.02)
    # 迎面拍的鼻子在眼睛和脖子之间；从侧面看两只眼睛叠在一起。
    assert find_top(*from_above(nose=(0, -65))) is None and find_top(*from_above(left=(6, -76))) is None
    # 从侧面看，腿让身体一段宽一段窄。
    mask, joints = from_above()
    mask[80:95, 120:200] = 255
    assert find_top(mask, joints) is None
    mask, joints = from_above()
    joints[TAIL, 2] = 0.2
    assert find_top(mask, joints) is None and measure_top(mask, joints) is None
    # 身体被画面切掉，量不到边。
    mask, joints = from_above()
    joints[:, 0] -= 100
    assert measure_top(mask[:, 100:], joints) is None


def test_width_comes_from_top_photo_then_breed_then_species():
    side = {"state": "done", "kind": "side", "result": {"raw": {"back": 60.0, "chest": 70.2, "waist": 60.0, "depth": 25.0}}}
    above = {"state": "done", "kind": "side", "result": {"view": "top", "share": 0.4}}
    fit = calibrate.Fit.default()

    def chest(runs, ratio=None):
        found = estimates(runs, {"back": [30]}, "dog", "short", fit, ratio=ratio)
        return found["best"]["chest"], found["width"], found["best"].get("width")

    plain, source, none = chest([side])
    assert plain["outer"] == pytest.approx(35.1) and source["from"] == "species" and none is None
    breed, source, _ = chest([side], 0.95)
    assert breed["outer"] / plain["outer"] == pytest.approx(1.09, abs=0.01) and source == {"from": "breed", "ratio": 0.95, "odd": False}
    # 俯拍：胸宽 = 0.4 × 背长 = 24，是胸深的 0.96 倍。
    seen, source, width = chest([side, above], 0.6)
    assert source["from"] == "top" and source["ratio"] == 0.96 and width["outer"] == 12
    assert seen["outer"] / plain["outer"] > breed["outer"] / plain["outer"] and seen["sigma"] / seen["value"] < plain["sigma"] / plain["value"]
    # 确认过的俯拍照优先；离谱的不用。
    sure = {"state": "done", "kind": "side", "result": {"view": "top", "share": 0.3, "checked": True}}
    assert chest([side, above, sure])[1]["ratio"] == 0.72
    assert chest([side, {**above, "result": {"share": 0.69}}])[1] == {"from": "species", "ratio": 0.78, "odd": True}


def test_same_chest_ratio_as_the_web_app():
    text = (Path(__file__).parents[2] / "core/species.ts").read_text()
    assert {name: float(re.search(rf"{name}: \{{ backLength.*?chestRatio: ([\d.]+)", text)[1]) for name in CHEST_RATIO} == CHEST_RATIO


def test_top_photo_widens_the_chest_and_can_be_switched(client):
    pet = add(client, species="dog", coat="short")
    record = pet["records"][0]["id"]
    put(client, record, picture())
    media = put(client, record, picture((10, 200, 90)), "上面.jpg").json()["id"]
    settle(client, pet["id"])
    client.patch(f"/api/records/{record}", json={"measurements": {"back": [30]}})
    path = f"/api/media/{media}/points"
    assert client.put(path, json={"points": dots(TOP)}).status_code == 400
    assert client.patch(f"/api/media/{media}", json={"view": "top"}).status_code == 204
    settle(client, pet["id"])
    narrow = {**TOP, "chestLeft": (99, 70), "chestRight": (101, 70)}
    assert client.put(path, json={"points": dots(narrow)}).status_code == 400
    before = client.get(f"/api/pets/{pet['id']}").json()["records"][0]["estimates"]
    assert client.put(path, json={"points": dots(TOP)}).json()["share"] == 0.48
    now = client.get(f"/api/pets/{pet['id']}").json()["records"][0]
    assert now["estimates"]["width"]["from"] == "top" and now["estimates"]["best"]["chest"]["value"] > before["best"]["chest"]["value"]
    # 又改回侧面照。
    client.patch(f"/api/media/{media}", json={"view": "side"})
    assert settle(client, pet["id"])["records"][0]["estimates"]["width"]["from"] == "species"


def test_top_photo_is_not_used_to_judge_the_breed(make, monkeypatch):
    mask, joints = from_above()

    class Eyes:
        def find(self, rgb):
            return Outline(mask, joints)

    monkeypatch.setattr(FakeProcessor, "outliner", lambda self: Eyes())
    monkeypatch.setattr(FakeProcessor, "identify", lambda *_: pytest.fail("俯拍照不该拿来判断品种"))
    with make() as client:
        pet = add(client)
        put(client, pet["records"][0]["id"], picture(size=(240, 240)))
        run = settle(client, pet["id"])["records"][0]["runs"][0]
        assert run["state"] == "done" and run["result"]["view"] == "top" and run["result"]["share"] == pytest.approx(0.48, abs=0.03) and "raw" not in run["result"]
        # 用户说是俯拍的，姿势没那么标准也量；说是侧面的就不再当成俯拍。
        joints[NOSE] = 0
        record = pet["records"][0]["id"]
        assert client.put(f"/api/records/{record}/media", params={"name": "旺财 俯拍.jpg"}, content=picture((9, 90, 200), (240, 240))).status_code == 201
        runs = settle(client, pet["id"])["records"][0]["runs"]
        assert [run["result"].get("view") for run in runs] == ["top", "top"]


@pytest.fixture
def held(monkeypatch):
    """第一次测量停在半路，直到放行。"""
    class Held:
        entered, gate, species = threading.Event(), threading.Event(), []
    held = Held()

    def slow(self, **request):
        held.species.append(request["species"])
        held.entered.set()
        assert held.gate.wait(10)
        return ask(self, **request)
    monkeypatch.setattr(Measurer, "ask", slow)
    yield held
    held.gate.set()


def test_changes_while_measuring_are_not_lost(client, held):
    pet = add(client, species="dog")
    record = pet["records"][0]["id"]
    media = put(client, record, picture()).json()["id"]
    assert held.entered.wait(5)
    client.patch(f"/api/pets/{pet['id']}", json={"species": "cat"})
    held.gate.set()
    runs = settle(client, pet["id"])["records"][0]["runs"]
    assert held.species == ["dog", "cat"] and [run["state"] for run in runs] == ["done"]
    held.gate.clear()
    held.entered.clear()
    client.post(f"/api/media/{media}/redo")
    assert held.entered.wait(5)
    assert client.patch(f"/api/media/{media}", json={"view": "top"}).status_code == 204
    held.gate.set()
    runs = settle(client, pet["id"])["records"][0]["runs"]
    assert len(runs) == 1 and runs[0]["result"]["view"] == "top" and "raw" not in runs[0]["result"]


def test_scan_uses_the_species_set_during_reconstruction(make, monkeypatch):
    seen = []

    def sizes(self, species, points):
        seen.append(species)
        if len(seen) == 1:
            processor.db.change("pets", pet, species="cat")
        return {"note": ""}

    class Rebuilt:
        def run(self, uploads, work, out):
            out.mkdir()
            return {"model": "model.sog"}
    monkeypatch.setattr(FakeProcessor, "scan_sizes", sizes)
    monkeypatch.setattr(FakeProcessor, "pipeline", lambda *_: Rebuilt())
    with make() as client:
        processor = client.app.state.processor
        found = add(client, species="dog")
        pet, record = found["id"], found["records"][0]["id"]
        run = processor.db.queue(record, "scan", None)
        processor.do_scan(processor.db.one("SELECT * FROM runs WHERE id=?", run), threading.Event())
    assert seen == ["dog", "cat"]


def test_second_start_leaves_the_first_alone(make, tmp_path, held):
    with make() as client:
        pet = add(client)
        put(client, pet["records"][0]["id"], picture())
        assert held.entered.wait(5)
        part = tmp_path / "数据/tmp/uploading.jpg"
        part.write_bytes(b"x")
        with pytest.raises(InUse):
            make()
        assert part.exists()
        assert client.get(f"/api/pets/{pet['id']}").json()["records"][0]["runs"][0]["state"] == "running"
        held.gate.set()
        settle(client, pet["id"])
    # 关掉以后可以再打开。
    with make() as client:
        assert len(client.get("/api/pets").json()) == 1


def test_table_import_measures_again_when_species_changes(client, monkeypatch):
    seen = []
    monkeypatch.setattr(Measurer, "ask", lambda self, **request: (seen.append(request["species"]), ask(self, **request))[1])
    pet = add(client, code="A", species="dog")
    put(client, pet["records"][0]["id"], picture())
    settle(client, pet["id"])
    assert client.post("/api/import", content="编号,物种\nA,狗\n".encode()).status_code == 200
    settle(client, pet["id"])
    assert seen == ["dog"]
    # 整份没有导入时也不重新量。
    assert client.post("/api/import", content="编号,物种\nA,猫\nB,鱼\n".encode()).status_code == 400
    settle(client, pet["id"])
    assert seen == ["dog"]
    assert client.post("/api/import", content="编号,物种\nA,猫\n".encode()).status_code == 200
    settle(client, pet["id"])
    assert seen == ["dog", "cat"]
