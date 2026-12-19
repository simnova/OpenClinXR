#!/usr/bin/env python3
"""Negative tests for the maintained capture tools (no pytest; script runner).

Fail-closed behaviour carried over from the deleted experiment tests:
captures refuse missing arguments / colour overrides / missing landmarks
before any server starts; the driver refuses bad slugs and missing inputs;
image comparison fails closed on missing files and detects shifts; the
reference cache rejects stale (changed camera/geometry/material) records.
Run: mise exec -- python3 test_capture.py
"""
import copy
import importlib.util
import json
import os
import pathlib
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[4]


def run(cmd, env_extra=None, timeout=180):
    env = {k: v for k, v in os.environ.items() if k != "NODE_OPTIONS"}
    if env_extra:
        env.update(env_extra)
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, cwd=ROOT, env=env)


def test_capture_driver_requires_args():
    out = run(["sh", str(HERE / "capture.sh")])
    assert out.returncode != 0, out.stdout + out.stderr
    out = run(["sh", str(HERE / "capture.sh"), "clinic", "nobody", "front", "/tmp/x"])
    assert out.returncode != 0
    out = run(["sh", str(HERE / "capture.sh"), "studio", "nurse", "front", "/tmp/x"])
    assert out.returncode != 0 and "CAPTURE_CAMJSON" in (out.stdout + out.stderr)


def test_studio_capture_fails_closed_without_args():
    out = run(["pnpm", "exec", "tsx", str(HERE / "studio-capture.mts")])
    assert out.returncode != 0, out.stdout[-2000:] + out.stderr[-2000:]


def test_studio_capture_refuses_colour_override():
    out = run(["pnpm", "exec", "tsx", str(HERE / "studio-capture.mts"),
               "x.glb", "/tmp/x", "label", "front"],
              env_extra={"CAPTURE_COLOR": "#ff0000", "CAPTURE_CAMJSON": str(HERE / "capture.sh")})
    assert out.returncode != 0
    assert "colour" in (out.stdout + out.stderr).lower()


def test_clinic_capture_fails_closed_without_landmarks():
    out = run(["pnpm", "exec", "tsx", str(HERE / "clinic-capture.mts"), "/tmp/x", "scen", "stem"])
    assert out.returncode == 2, (out.returncode, out.stdout[-1000:], out.stderr[-1000:])
    assert "LANDMARKS_JSON" in (out.stdout + out.stderr)


def load_tool(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_compare_images_detects_shift_and_fails_closed():
    ci = load_tool("compare_images", "compare-images.py")
    with tempfile.TemporaryDirectory() as td:
        td = pathlib.Path(td)
        a = np.zeros((20, 30, 3), dtype=np.uint8); a[5:15, 10:20] = 200
        b = np.zeros_like(a); b[5:15, 13:23] = 200
        Image.fromarray(a).save(td / "a.png"); Image.fromarray(b).save(td / "b.png")
        same = ci.compare(td / "a.png", td / "a.png")
        assert same["pixel"]["identical"] and same["silhouette"]["iou"] == 1.0
        shifted = ci.compare(td / "a.png", td / "b.png")
        assert shifted["pixel"]["mae"] > 0 and shifted["silhouette"]["iou"] < 0.6
        out = run([sys.executable, str(HERE / "compare-images.py"), str(td / "a.png"), str(td / "nope.png")])
        assert out.returncode != 0 and "MISSING" in (out.stdout + out.stderr)


def test_landmark_rms_shift_fails():
    ci = load_tool("compare_images2", "compare-images.py")
    rng = np.random.default_rng(0)
    can = rng.uniform(0, 1280, (50, 2))
    assert ci.landmark_rms(can, can)["rmsPx"] == 0.0
    shifted = ci.landmark_rms(can + np.array([2.0, 0.0]), can)
    assert shifted["rmsPx"] > 1.0


def test_make_sheets_native_crop_and_missing_fails():
    ms = load_tool("make_sheets", "make-sheets.py")
    with tempfile.TemporaryDirectory() as td:
        td = pathlib.Path(td)
        Image.new("RGB", (30, 20), (200, 0, 0)).save(td / "a.png")
        Image.new("RGB", (30, 20), (0, 0, 200)).save(td / "b.png")
        out = td / "sheet.png"
        size = ms.make_sheet([ms.parse_item(f"a|{td}/a.png|5,5,10,8"),
                              ms.parse_item(f"b|{td}/b.png")], out, 2)
        # native crops + 24px bars, no resize; row height is the tallest panel
        assert size == (10 + 30, 20 + 24), size
        assert Image.open(out).size == size
        try:
            ms.make_sheet([ms.parse_item(f"x|{td}/nope.png")], td / "bad.png", 1)
        except SystemExit as e:
            assert "MISSING" in str(e)
        else:
            raise AssertionError("missing sheet input must fail closed")


def test_cache_key_changes_with_camera_and_canonical():
    spec = importlib.util.spec_from_file_location("reference_cache", HERE / "reference-cache.py")
    rc = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(rc)
    base = {"subject": "nurse", "view": "profile_p", "resolution": [8, 6],
            "sampling": {"seeds": [0]}, "camera": {"position": [0, 0, 1]}}
    key = rc.cache_key(base)
    assert rc.cache_key(copy.deepcopy(base)) == key
    changed = copy.deepcopy(base); changed["camera"]["position"] = [0, 0, 2]
    assert rc.cache_key(changed) != key
    changed2 = copy.deepcopy(base); changed2["canonicalSha256"] = "0" * 64
    assert rc.cache_key(changed2) != key


def test_capture_sources_keep_fail_closed_guards():
    studio = (HERE / "studio-capture.mts").read_text()
    assert "colour env override refused" in studio
    assert "CAPTURE_CANONICAL_URL required for advanced modes" in studio
    clinic = (HERE / "clinic-capture.mts").read_text()
    assert "— refusing drifted freeze" in clinic
    assert "guides-clinic.json sha1" in clinic and "refusing" in clinic
    assert "density provenance mismatch" in clinic


if __name__ == "__main__":
    import inspect
    failed = 0
    for name, fn in sorted((n, f) for n, f in globals().items() if n.startswith("test_") and callable(f)):
        try:
            fn()
            print(f"PASS {name}")
        except Exception as e:  # noqa: BLE001 - runner must report and continue
            failed += 1
            print(f"FAIL {name}: {type(e).__name__}: {e}")
    sys.exit(1 if failed else 0)
