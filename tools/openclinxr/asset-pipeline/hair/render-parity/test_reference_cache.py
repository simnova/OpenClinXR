#!/usr/bin/env python3
"""A28 S1 cache tests: hit validation, corruption, changed camera/geometry/material rejection."""
import copy, hashlib, importlib.util, json, pathlib, re, tempfile
import cv2
import numpy as np

spec = importlib.util.spec_from_file_location("reference_cache", pathlib.Path(__file__).with_name("reference-cache.py"))
rc = importlib.util.module_from_spec(spec); spec.loader.exec_module(rc)

# The Linux opencv wheel (CI) is built without OpenEXR. The cache rules under test
# do not depend on the codec, so there the seeds are .npy bytes under .exr names.
HAS_EXR = re.search(r"OpenEXR:\s+NO", cv2.getBuildInformation()) is None
if not HAS_EXR:
    rc.load_exr_rgb = lambda path: np.load(path).astype(np.float64)

def make_exr(path, wh=(8, 6), value=0.5):
    w, h = wh
    img = np.full((h, w, 3), value, dtype=np.float32)
    if HAS_EXR:
        assert cv2.imwrite(str(path), img[:, :, ::-1])
    else:
        with open(path, "wb") as f:
            np.save(f, img)
    return path

def expect_raise(fn, label):
    try:
        fn()
    except Exception as e:
        print(f"OK reject {label}: {type(e).__name__}: {e}")
        return
    raise AssertionError(f"expected rejection: {label}")

def main():
    with tempfile.TemporaryDirectory() as td:
        td = pathlib.Path(td)
        cov = np.ones((6, 8), dtype=np.float32)
        np.save(td / "cov.npy", cov)
        seed = make_exr(td / "s0.exr")
        man = td / "manifest.json"; man.write_text("{}")
        entry = {"record": {"subject": "nurse", "view": "profile_p", "resolution": [8, 6],
                            "sampling": {"seeds": [0]}, "camera": {"position": [0, 0, 1]}},
                 "coveragePath": str(td / "cov.npy"),
                 "coverageSha256": rc.sha256_file(td / "cov.npy"),
                 "manifestPath": str(man), "manifestSha256": rc.sha256_file(man),
                 "seeds": [{"path": str(seed), "sha256": rc.sha256_file(seed), "seed": 0, "width": 8, "height": 6}]}
        entry["key"] = rc.cache_key(entry["record"])
        assert rc.validate_entry(entry) is True
        print("OK valid entry passes")
        # warm lookup
        cdir = td / "cache"; (cdir / "entries" / entry["key"]).mkdir(parents=True)
        (cdir / "entries" / entry["key"] / "entry.json").write_text(json.dumps(entry))
        assert rc.lookup(cdir, entry["record"])["key"] == entry["key"]
        print("OK cache hit validates")
        # changed camera -> miss
        rec2 = copy.deepcopy(entry["record"]); rec2["camera"]["position"] = [0, 0, 2]
        expect_raise(lambda: rc.lookup(cdir, rec2), "changed camera key")
        # changed geometry -> miss
        rec3 = copy.deepcopy(entry["record"]); rec3["canonicalSha256"] = "0" * 64
        expect_raise(lambda: rc.lookup(cdir, rec3), "changed geometry key")
        # changed material -> miss
        rec4 = copy.deepcopy(entry["record"]); rec4["materialHash"] = "f" * 64
        expect_raise(lambda: rc.lookup(cdir, rec4), "changed material key")
        # corruption: flip bytes in the referenced EXR copy
        bad = make_exr(td / "bad.exr", value=0.0)
        entry2 = copy.deepcopy(entry); entry2["seeds"][0]["path"] = str(bad)
        entry2["seeds"][0]["sha256"] = rc.sha256_file(bad)
        expect_raise(lambda: rc.validate_entry(entry2), "all-black seed")
        with open(seed, "r+b") as f:
            f.seek(100); f.write(b"\xff\xff")
        expect_raise(lambda: rc.validate_entry(entry), "corrupted seed bytes (sha)")
        # missing seed completeness
        entry3 = copy.deepcopy(entry); entry3["seeds"] = []
        expect_raise(lambda: rc.validate_entry(entry3), "missing seed")
    print("test_reference_cache OK")

if __name__ == "__main__":
    main()
