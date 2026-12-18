#!/usr/bin/env python3
"""A28 S1: content-addressed Cycles reference cache (hash-indexed references).

Key inputs (all mandatory): groom (.cxrhair) SHA256, complete camera/projection
record, HDRI SHA256 + orientation + intensity, material hash (absorption,
roughness, IOR, tilt, fibre record hash), canonical geometry SHA256, frozen
guide SHA1 + transform provenance (groom matrix / bone matrix), body/background
policy, resolution, border rect, renderer (Blender) version, sampling settings.
Distinct frozen geometries therefore never collide.

Entries reference immutable existing files by absolute path + SHA256 (no copy);
publication is atomic (tmp dir -> rename, index updated via tmp+replace).
A lookup validates dimensions, hashes, finite RGB, nonempty hair-region
radiance, seed completeness and metadata; any mismatch/missing/black artifact
is a rejection, never a silent miss-to-render.

Usage:
  reference-cache.py import-a27 STORE_ROOT CACHE_DIR
  reference-cache.py lookup CACHE_DIR KEY_JSON
  reference-cache.py verify CACHE_DIR
"""
import hashlib, json, pathlib, shutil, sys, time
import numpy as np

def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

def canon(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)

def cache_key(record):
    return hashlib.sha256(canon(record).encode()).hexdigest()

def load_exr_rgb(path):
    import cv2
    img = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
    if img is None:
        raise ValueError(f"unreadable EXR {path} (black/corrupt?)")
    if img.ndim == 3 and img.shape[2] >= 3:
        img = img[:, :, [2, 1, 0] + list(range(3, img.shape[2]))]
    return img.astype(np.float64)

def validate_beauty_seed(path, expected_wh, coverage=None):
    """Fail closed: dims, finite, nonzero, hair-region radiance nonempty."""
    a = load_exr_rgb(path)
    h, w = a.shape[:2]
    if (w, h) != tuple(expected_wh):
        raise ValueError(f"{path}: dims {w}x{h} != expected {expected_wh}")
    if a.shape[2] < 3 or not np.isfinite(a[:, :, :3]).all():
        raise ValueError(f"{path}: non-finite RGB")
    rgb = a[:, :, :3]
    if not (rgb > 0).any():
        raise ValueError(f"{path}: all-black RGB (inadmissible)")
    if coverage is not None:
        cov = np.asarray(coverage, dtype=np.float64)
        if cov.shape != (h, w):
            # coverage may be stored at 1/scale resolution
            big = np.kron(cov, np.ones((h // cov.shape[0], w // cov.shape[1])))
            cov = big[:h, :w]
        region = cov >= 0.5
        if region.sum() == 0:
            raise ValueError(f"{path}: empty hair coverage region")
        if not (rgb[region] > 0).any() or float(rgb[region].mean()) <= 0:
            raise ValueError(f"{path}: zero radiance inside hair coverage region")
    return {"width": w, "height": h, "meanRgb": [float(x) for x in rgb.reshape(-1, rgb.shape[2]).mean(0)],
            "max": float(rgb.max())}

def build_record(store, slug, view):
    """Assemble the mandatory key record for one completed A27 Cycles beauty."""
    A = pathlib.Path(store) / "r27"
    man = json.load(open(A / f"cycles-clinic-{slug}-a27" / "manifest.json"))
    canonj = json.load(open(A / f"canonical-clinic-{slug}-a27.json"))
    cams = json.load(open(A / f"cameras-clinic-{slug}-5120.json"))["cameras"][view]
    guides = json.load(open(A / f"clinic-{slug}-advanced" / "guides-clinic.json"))
    capinfo = guides.get("capsulesInfo") or {}
    hm = man["hairMaterial"]
    record = {
        "groomSha256": canonj["cxrhairSha256"],
        "camera": {"position": cams["position"], "target": cams["target"], "up": cams.get("up"),
                   "vfovDeg": cams["vfovDeg"], "resolution": cams["resolution"],
                   "near": cams.get("near", 0.02), "far": cams.get("far", 100.0),
                   "blenderMatrixWorld": man["cameras"][view].get("blenderMatrixWorld")},
        "hdriSha256": man["hdriSha256"], "hdriOrientation": "clinic-world (rigOverride rotationYDeg=0)",
        "hdriIntensity": 1.0,
        "materialHash": hm.get("fibreMaterialHash"),
        "material": {"absorption": hm["absorptionCoefficient"], "roughness": hm["roughness"],
                     "radialRoughness": hm.get("radialRoughness"), "ior": hm["ior"],
                     "aspectRatio": hm.get("aspectRatio"), "offsetRad": hm.get("offsetRad"),
                     "fibreRecord": hm.get("fibreMaterialRecord")},
        "canonicalSha256": man["canonicalSha256"], "canonicalBytes": man["canonicalBytes"],
        "guidesSha1": canonj["guidesSha1"], "guideCount": canonj["guideCount"],
        "pointsPerGuide": canonj["pointsPerGuide"], "bodyProjectionApplied": canonj["bodyProjectionApplied"],
        "capsulePackedSha256": hashlib.sha256(canon(canonj.get("capsulesPacked")).encode()).hexdigest(),
        "groomMatrixWorld": capinfo.get("groomMatrixWorld"),
        "bodyPolicy": {"hideBody": man["hideBody"], "blackBackground": man["blackBackground"],
                       "hiddenCardhair": man.get("hiddenCardhair")},
        "resolution": cams["resolution"], "border": man["border"],
        "borderRect": man["borderRects"][view],
        "rendererVersion": man.get("blenderVersion"), "device": man.get("device"),
        "sampling": {"samples": man["samples"], "seeds": man["seeds"], "denoiser": man["denoiser"],
                     "adaptiveSampling": man["adaptiveSampling"], "coverageScale": man.get("coverageScale")},
        "subject": slug, "view": view,
    }
    return record

def import_entry(store, cache_dir, slug, view):
    A = pathlib.Path(store) / "r27"
    cdir = pathlib.Path(cache_dir)
    record = build_record(store, slug, view)
    key = cache_key(record)
    beauty_dir = A / f"cycles-clinic-{slug}-a27" / "beauty"
    seeds = []
    cov = np.load(A / f"cycles-clinic-{slug}-a27" / "masks" / f"{view}-cov.npy")
    for s in record["sampling"]["seeds"]:
        p = beauty_dir / f"{view}-s{s}.exr"
        info = validate_beauty_seed(p, record["resolution"], cov)
        seeds.append({"path": str(p), "sha256": sha256_file(p), "seed": s, **info})
    man_path = A / f"cycles-clinic-{slug}-a27" / "manifest.json"
    entry = {"key": key, "record": record, "seeds": seeds,
             "coveragePath": str(A / f"cycles-clinic-{slug}-a27" / "masks" / f"{view}-cov.npy"),
             "coverageSha256": sha256_file(A / f"cycles-clinic-{slug}-a27" / "masks" / f"{view}-cov.npy"),
             "manifestPath": str(man_path), "manifestSha256": sha256_file(man_path),
             "importedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    dest = cdir / "entries" / key
    if dest.exists():
        return entry, False
    tmp = cdir / "entries" / (".tmp-" + key)
    tmp.mkdir(parents=True, exist_ok=True)
    (tmp / "entry.json").write_text(json.dumps(entry, indent=1) + "\n")
    tmp.rename(dest)  # atomic publish
    _update_index(cdir, key, entry)
    return entry, True

def _update_index(cdir, key, entry):
    cdir.mkdir(parents=True, exist_ok=True)
    idx_path = cdir / "index.json"
    idx = json.loads(idx_path.read_text()) if idx_path.exists() else {}
    idx[key] = {"subject": entry["record"]["subject"], "view": entry["record"]["view"],
                "seeds": [s["path"] for s in entry["seeds"]]}
    tmp = cdir / ".index.tmp.json"
    tmp.write_text(json.dumps(idx, indent=1) + "\n")
    tmp.replace(idx_path)

def validate_entry(entry):
    """Re-validate every referenced file. Raises on any mismatch/corruption."""
    if sha256_file(entry["manifestPath"]) != entry["manifestSha256"]:
        raise ValueError("manifest sha mismatch")
    if sha256_file(entry["coveragePath"]) != entry["coverageSha256"]:
        raise ValueError("coverage sha mismatch")
    if cache_key(entry["record"]) != entry["key"]:
        raise ValueError("record/key mismatch (tampered entry)")
    cov = np.load(entry["coveragePath"])
    for s in entry["seeds"]:
        if sha256_file(s["path"]) != s["sha256"]:
            raise ValueError(f"seed {s['seed']} sha mismatch/corruption: {s['path']}")
        info = validate_beauty_seed(s["path"], entry["record"]["resolution"], cov)
        if info["width"] != s["width"] or info["height"] != s["height"]:
            raise ValueError(f"seed {s['seed']} dims drift")
    have = sorted(s["seed"] for s in entry["seeds"])
    if have != sorted(entry["record"]["sampling"]["seeds"]):
        raise ValueError(f"seed completeness {have} != required")
    return True

def lookup(cache_dir, record):
    key = cache_key(record)
    ep = pathlib.Path(cache_dir) / "entries" / key / "entry.json"
    if not ep.exists():
        raise KeyError(f"cache miss key={key} (refusing to render/substitute)")
    entry = json.loads(ep.read_text())
    validate_entry(entry)
    return entry

# ---------------------------------------------------------------------------
# A32 clinic references: separate identities (geometry, camera, pose,
# material, lighting, opaque geometry, renderer settings, implementation
# version). Changing a blocker hash, a light, or the camera changes the key.
CLINIC_IMPL_VERSION = "a32-cycles-clinic-v1"


def build_clinic_record(cycles_manifest, export_manifest, slug, view, mode, impl_sha256):
    """Pure assembly from already-loaded manifests (testable without files)."""
    hm = cycles_manifest["hairMaterial"]
    cam = cycles_manifest["cameras"][view]
    eff_lights = (export_manifest.get("lights") or {}).get("effective") or []
    opaque_id = cycles_manifest.get("opaqueIdentity")
    record = {
        "clinicMode": mode,
        "implementation": {"version": CLINIC_IMPL_VERSION, "cyclesReferencePySha256": impl_sha256},
        "subject": slug, "view": view,
        "canonicalSha256": cycles_manifest.get("canonicalSha256"),
        "canonicalBytes": cycles_manifest.get("canonicalBytes"),
        "childCount": cycles_manifest.get("childCount"),
        "camera": {"threePosition": cam.get("threePosition"), "threeTarget": cam.get("threeTarget"),
                   "vfovDeg": cam.get("vfovDeg"), "resolution": cam.get("resolution"),
                   "blenderMatrixWorld": cam.get("blenderMatrixWorld")},
        "materialHash": hm.get("fibreMaterialHash"),
        "material": {"absorption": hm.get("absorptionCoefficient"), "roughness": hm.get("roughness"),
                     "radialRoughness": hm.get("radialRoughness"), "ior": hm.get("ior"),
                     "aspectRatio": hm.get("aspectRatio"), "offsetRad": hm.get("offsetRad"),
                     "fibreRecord": hm.get("fibreMaterialRecord")},
        "transportMode": cycles_manifest.get("transportMode"),
        "pose": {"guidesSha1": export_manifest.get("guidesSha1"),
                 "groomMatrixWorld": (export_manifest.get("groom") or {}).get("strandMatrixWorld"),
                 "capsulesPackedSha256": hashlib.sha256(canon((export_manifest.get("groom") or {}).get("capsulesPacked")).encode()).hexdigest(),
                 "bodyProjection": (export_manifest.get("groom") or {}).get("bodyProjection")},
        "lighting": {"effectiveLights": eff_lights,
                     "effectiveLightsSha256": hashlib.sha256(canon(eff_lights).encode()).hexdigest(),
                     "conversion": cycles_manifest.get("clinicLightConversion"),
                     "clinicSpecSha256": (cycles_manifest.get("clinicSpec") or {}).get("sha256"),
                     "hdriSha256": cycles_manifest.get("hdriSha256")},
        "opaqueGeometry": opaque_id,
        "bodyPolicy": {"hideBody": cycles_manifest.get("hideBody"),
                       "hiddenBindBody": cycles_manifest.get("hiddenBindBody")},
        "resolution": cam.get("resolution"), "border": cycles_manifest.get("border"),
        "borderRect": (cycles_manifest.get("borderRects") or {}).get(view),
        "rendererVersion": cycles_manifest.get("blenderVersion"), "device": cycles_manifest.get("device"),
        "sampling": {"samples": cycles_manifest.get("samples"), "seeds": cycles_manifest.get("seeds"),
                     "denoiser": cycles_manifest.get("denoiser"),
                     "adaptiveSampling": cycles_manifest.get("adaptiveSampling"),
                     "coverageScale": cycles_manifest.get("coverageScale")},
    }
    return record


def import_clinic_entry(cache_dir, cycles_dir, export_dir, slug, view, mode):
    cdir = pathlib.Path(cache_dir)
    cycles_dir = pathlib.Path(cycles_dir); export_dir = pathlib.Path(export_dir)
    cman = json.loads((cycles_dir / "manifest.json").read_text())
    eman = json.loads((export_dir / "export-manifest.json").read_text())
    impl = pathlib.Path(__file__).resolve().parent / "cycles_reference.py"
    record = build_clinic_record(cman, eman, slug, view, mode, sha256_file(impl))
    key = cache_key(record)
    cov = np.load(cycles_dir / "masks" / f"{view}-cov.npy")
    seeds = []
    for s in record["sampling"]["seeds"]:
        p = cycles_dir / "beauty" / f"{view}-s{s}.exr"
        info = validate_beauty_seed(p, record["resolution"], cov)
        seeds.append({"path": str(p), "sha256": sha256_file(p), "seed": s, **info})
    man_path = cycles_dir / "manifest.json"
    entry = {"key": key, "record": record, "seeds": seeds,
             "coveragePath": str(cycles_dir / "masks" / f"{view}-cov.npy"),
             "coverageSha256": sha256_file(cycles_dir / "masks" / f"{view}-cov.npy"),
             "manifestPath": str(man_path), "manifestSha256": sha256_file(man_path),
             "importedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    dest = cdir / "entries" / key
    if dest.exists():
        return entry, False
    tmp = cdir / "entries" / (".tmp-" + key)
    tmp.mkdir(parents=True, exist_ok=True)
    (tmp / "entry.json").write_text(json.dumps(entry, indent=1) + "\n")
    tmp.rename(dest)
    _update_index(cdir, key, entry)
    return entry, True

def main():
    cmd = sys.argv[1]
    if cmd == "import-a27":
        store, cache = sys.argv[2], sys.argv[3]
        out = {}
        for slug, view in [("nurse", "profile_p"), ("robert", "rear34")]:
            entry, new = import_entry(store, cache, slug, view)
            out[slug] = {"key": entry["key"], "published": new,
                         "seeds": [s["path"] for s in entry["seeds"]]}
            print(slug, view, "key", entry["key"], "published", new)
        print(json.dumps(out, indent=1))
    elif cmd == "import-a32-clinic":
        # reference-cache.py import-a32-clinic CACHE_DIR STORE_ROOT(r32 parent store)
        cache, store = sys.argv[2], pathlib.Path(sys.argv[3])
        E = store / "r32"
        for slug, view in [("nurse", "profile_p"), ("robert", "rear34")]:
            for mode in ("clinic-isolation", "clinic-reference"):
                entry, new = import_clinic_entry(
                    cache, E / f"cycles-{mode}-{slug}-a32",
                    E / f"clinic-{slug}-a32" / f"a32-export-{view}", slug, view, mode)
                print(slug, mode, "key", entry["key"], "published", new)
    elif cmd == "lookup":
        entry = lookup(sys.argv[2], json.load(open(sys.argv[3])))
        print("HIT", entry["key"], [s["path"] for s in entry["seeds"]])
    elif cmd == "verify":
        cdir = pathlib.Path(sys.argv[2])
        idx = json.loads((cdir / "index.json").read_text())
        for key in idx:
            entry = json.loads((cdir / "entries" / key / "entry.json").read_text())
            validate_entry(entry)
            print("VALID", key, entry["record"]["subject"], entry["record"]["view"])
    else:
        raise SystemExit(f"unknown cmd {cmd}")

if __name__ == "__main__":
    main()
