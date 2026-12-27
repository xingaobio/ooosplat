import numpy as np
import pytest

from petfit import geometry as g


def look_at(eye, target=(0, 0, 0), up=(0, 1, 0)):
    """COLMAP 相机：x 右，y 下，z 前。"""
    forward = np.subtract(target, eye).astype(float)
    forward /= np.linalg.norm(forward)
    right = np.cross(forward, up)
    right /= np.linalg.norm(right)
    rotation = np.stack([right, np.cross(forward, right), forward])
    return rotation, -rotation @ np.asarray(eye, float)


def orbit(turn, count=36, sweep=360, tilt=30):
    views = []
    for i in range(count):
        a, t = np.radians(i / count * sweep), np.radians(tilt)
        eye = turn.T @ (6 * np.array([np.cos(a) * np.cos(t), np.sin(t), np.sin(a) * np.cos(t)]))
        rotation, translation = look_at(eye, up=turn.T @ [0, 1, 0])
        views.append(g.View(f"{i:04d}.jpg", 1, rotation, translation))
    return views


def dog(rng):
    body = rng.uniform([-1, 0, -0.3], [1, 0.6, 0.3], (3000, 3))
    head = rng.uniform([0.9, 0.6, -0.2], [1.5, 1.1, 0.2], (600, 3))
    return np.vstack([body, head])


TURN = g.rotation_from_quaternion(np.array([0.7, 0.3, -0.5, 0.4]))


@pytest.mark.parametrize("sweep", [360, 150])
def test_upright_recovers_gravity_and_head(sweep):
    # 只绕半圈、镜头下压 30 度时也要转正。
    points = dog(np.random.default_rng(1)) @ TURN
    result = g.upright(orbit(TURN, sweep=sweep), points)
    assert np.allclose(result @ result.T, np.eye(3), atol=1e-9)
    assert np.linalg.det(result) == pytest.approx(1)
    assert result[1] @ TURN[1] > np.cos(np.radians(2))
    assert result[0] @ TURN[0] > np.cos(np.radians(8))


def test_coverage_reports_missing_side():
    points = dog(np.random.default_rng(1))
    assert g.coverage(orbit(np.eye(3)), points, np.eye(3)) == 360
    assert 140 < g.coverage(orbit(np.eye(3), sweep=180), points, np.eye(3)) < 200


def test_quaternion_round_trip():
    x, y, z, w = g.quaternion_from_rotation(TURN)
    assert np.allclose(g.rotation_from_quaternion(np.array([w, x, y, z])), TURN)


def test_ply_round_trip(tmp_path):
    data = np.zeros(5, [("x", "<f4"), ("opacity", "<f4")])
    data["x"] = range(5)
    g.write_ply(tmp_path / "a.ply", data)
    assert np.array_equal(g.read_ply(tmp_path / "a.ply"), data)


def test_hull_and_filter_keep_only_subject(tmp_path):
    views, size, f = orbit(np.eye(3)), 200, 300
    cameras = {1: (size, size, f, size / 2, size / 2)}
    ys, xs = np.mgrid[:size, :size]
    # 半径 1 的球，从 6 之外看到的圆。
    disc = (np.hypot(xs - size / 2, ys - size / 2) < f / np.sqrt(35)).astype(np.uint8) * 255
    masks = {view.name: disc for view in views}
    sphere = np.random.default_rng(2).normal(size=(200, 3))
    sphere /= np.linalg.norm(sphere, axis=1, keepdims=True)
    everything = np.vstack([sphere * 0.98, np.random.default_rng(3).uniform(2, 3, (50, 3))])
    (tmp_path / "points3D.txt").write_text("# head\n" + "".join(f"{i} {x} {y} {z} 1 2 3 0.5 1 1\n" for i, (x, y, z) in enumerate(everything)))
    (tmp_path / "images.txt").write_text("".join(f"{i} 1 0 0 0 0 0 0 1 {v.name}\n5 5 1\n" for i, v in enumerate(views)))
    kept = g.filter_points(tmp_path, 0.7, views, cameras, masks)
    assert len(kept) == 200
    added = g.add_hull_points(tmp_path, kept, views, cameras, masks, lambda name: np.full((size, size, 3), 77, np.uint8), grid=40)
    rows = [line.split() for line in (tmp_path / "points3D.txt").read_text().splitlines()]
    hull = np.array([row[1:4] for row in rows[200:]], float)
    assert added == len(hull) > 500
    assert len({row[0] for row in rows}) == len(rows)
    assert 0.85 < np.median(np.linalg.norm(hull, axis=1)) < 1.15
    assert rows[-1][4:7] == ["77"] * 3
