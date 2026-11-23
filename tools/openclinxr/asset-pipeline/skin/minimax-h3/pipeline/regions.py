"""Regions, CC0 base pick, tone shift, crops and layout guides.

Run:  regions.py --run <run>            (reads <run>/plan.json, <run>/base/mesh.npz)
      python3 -m pipeline.regions --measure-skins <dir>  (rewrites base-skins.json next to this file)

Region rule (design step 3): per-face mean of summed bone weights; a face joins the
group with the largest sum when that sum >= 0.5.
  face            head + jaw + facial-muscle bones, mean normal . front > 0.2, centroid
                  below (top of the eyelid zone + 45 mm; eyebrow line + 30 mm)
  neck            neck01..03, mean normal . front > -0.3 (the nape is under hair)
  forearm_hand_L  lowerarm01/02.L, wrist.L, finger*.L, metacarpal*.L
  forearm_hand_R  same for .R
Feature zones (red in the guide): faces whose vertices mostly carry orbicularis03/04 weight
>= 0.3 (eyelids; eye.L/R weight the eyeball helpers, not the body) or oris* weight >= 0.3
(lips). The hm08 body is closed, so there are no hole loops to trace.
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

import cv2
import numpy as np
from scipy.spatial import cKDTree

from lib import skinlib as L

FRONT = np.array([0.0, -1.0, 0.0])  # MPFB basemesh faces -Y, Z up
FACE_PREFIXES = ("head", "jaw", "levator", "oculi", "oris", "orbicularis", "risorius", "temporalis", "special", "eye.")
NECK = ("neck01", "neck02", "neck03")
REGIONS = ("face", "neck", "forearm_hand_L", "forearm_hand_R")
# Units sent to the provider. neck is classified (for the record) but not sent in round 1:
# its 78 faces fall on four UV slivers at island edges, and it sits under the collar.
SENT = ("face", "forearm_hand_L", "forearm_hand_R")
MIN_ISLAND = 0.002 * L.ATLAS * L.ATLAS
CROP_LONG = 2048
PAD = 32
FEATHER = 16
EXCLUDE_RE = re.compile(r"makeup|genital|sexy|tattoo|suit|eyeliner|emo_eyes|toon|superseded", re.IGNORECASE)
BASE_SKINS = L.DATA / "base-skins.json"
GREY, RED, BLUE = (128, 128, 128), (255, 0, 0), (0, 0, 255)


def _arm_cols(names: list[str], side: str) -> list[int]:
    return [i for i, n in enumerate(names)
            if n.endswith("." + side) and (n.startswith(("lowerarm", "wrist", "finger", "metacarpal")))]


def classify_faces(mesh: dict) -> dict:
    names = [str(n) for n in mesh["weight_names"]]
    w = mesh["weights"].astype(np.float64)
    v = mesh["vertices"]
    vn = mesh["vertex_normals"]
    body = w[:, names.index("body")] > 0.5
    groups = {
        "face": [i for i, n in enumerate(names) if n.startswith(FACE_PREFIXES)],
        "neck": [names.index(n) for n in NECK if n in names],
        "forearm_hand_L": _arm_cols(names, "L"),
        "forearm_hand_R": _arm_cols(names, "R"),
    }
    vsum = np.stack([w[:, cols].sum(1) for cols in groups.values()], axis=1)
    eye_cols = [i for i, n in enumerate(names) if n.startswith(("orbicularis03", "orbicularis04"))]
    lip_cols = [i for i, n in enumerate(names) if n.startswith("oris")]
    eye_v = w[:, eye_cols].max(1) >= 0.3
    lip_v = w[:, lip_cols].max(1) >= 0.3
    brow_cut = float(v[eye_v & body, 2].max()) + 0.045

    start, count, lv = mesh["poly_start"], mesh["poly_count"], mesh["loop_vert"]
    out = {r: [] for r in REGIONS}
    zones = {"eyes": [], "lips": []}
    for f, (s, c) in enumerate(zip(start.tolist(), count.tolist(), strict=True)):
        idx = lv[s:s + c]
        if not body[idx].all():
            continue
        if eye_v[idx].mean() >= 0.5:
            zones["eyes"].append(f)
        if lip_v[idx].mean() >= 0.5:
            zones["lips"].append(f)
        m = vsum[idx].mean(0)
        g = int(np.argmax(m))
        if m[g] < 0.5:
            continue
        region = REGIONS[g]
        nrm = vn[idx].mean(0)
        nrm = nrm / (np.linalg.norm(nrm) or 1.0)
        facing = float(nrm @ FRONT)
        if region == "face" and (facing <= 0.2 or float(v[idx, 2].mean()) > brow_cut):
            continue
        if region == "neck" and facing <= -0.3:
            continue
        out[region].append(f)
    return {"regions": out, "zones": zones, "brow_cut_z": brow_cut}


def islands(mask: np.ndarray, region: str) -> list[np.ndarray]:
    """Split a region mask into UV islands >= MIN_ISLAND texels, largest first.
    face keeps its largest island only (eyeballs and mouth interior sit on other islands)."""
    n, lab, stats, _ = cv2.connectedComponentsWithStats((mask > 0.5).astype(np.uint8), connectivity=8)
    comps = sorted([i for i in range(1, n) if stats[i, cv2.CC_STAT_AREA] >= MIN_ISLAND],
                   key=lambda i: (-int(stats[i, cv2.CC_STAT_AREA]), i))
    if region == "face":
        comps = comps[:1]
    return [(lab == i).astype(np.float64) for i in comps]


def clamp_box(x0: float, y0: float, x1: float, y1: float, size: int = L.ATLAS) -> tuple[int, int, int, int]:
    x0, y0, x1, y1 = x0 - PAD, y0 - PAD, x1 + PAD, y1 + PAD
    w, h = x1 - x0, y1 - y0
    if w > 3 * h:
        d = (w // 3 - h + 1) // 2 + 1
        y0, y1 = y0 - d, y1 + d
    elif h > 3 * w:
        d = (h // 3 - w + 1) // 2 + 1
        x0, x1 = x0 - d, x1 + d

    def fit(a, b):
        if a < 0:
            b, a = b - a, 0
        if b > size:
            a, b = max(0, a - (b - size)), size
        return a, b

    x0, x1 = fit(x0, x1)
    y0, y1 = fit(y0, y1)
    return int(x0), int(y0), int(x1), int(y1)


def crop_size(box) -> tuple[int, int]:
    w, h = box[2] - box[0], box[3] - box[1]
    s = CROP_LONG / max(w, h)
    return max(1, round(w * s)), max(1, round(h * s))


def contours(mask: np.ndarray):
    cs, _ = cv2.findContours((mask > 0.5).astype(np.uint8), cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)
    return cs


def draw_guide(mask4k: np.ndarray, zone4k: np.ndarray, box, size_wh) -> np.ndarray:
    x0, y0, x1, y1 = box
    sx = size_wh[0] / (x1 - x0)
    sy = size_wh[1] / (y1 - y0)
    sub = cv2.resize((mask4k[y0:y1, x0:x1] > 0.5).astype(np.uint8), size_wh, interpolation=cv2.INTER_NEAREST)
    g = np.zeros((size_wh[1], size_wh[0], 3), np.uint8)
    g[sub > 0] = GREY

    def poly(cs, colour):
        pts = [np.round((c[:, 0, :] - [x0, y0]) * [sx, sy]).astype(np.int32) for c in cs]
        cv2.polylines(g, pts, True, colour, thickness=3, lineType=cv2.LINE_8)

    poly(contours(mask4k), BLUE)
    poly(contours(zone4k), RED)
    return g


# --- CC0 base skins ------------------------------------------------------------------

def staged_skins(skins_dir: str) -> list[dict]:
    pack = {}
    for f in sorted(Path(skins_dir, "packs").glob("*.json")):
        pack.update(json.loads(f.read_text()))
    rows = []
    for mhmat in sorted(Path(skins_dir, "skins").glob("*/*.mhmat"), key=str):
        sid = Path(mhmat).parent.name
        text = Path(mhmat).read_text(encoding="utf-8", errors="replace")
        tags = [ln.split(None, 1)[1].strip().lower() for ln in text.splitlines()
                if ln.startswith("tag ") and len(ln.split(None, 1)) > 1]
        diff = [ln.split(None, 1)[1].strip() for ln in text.splitlines() if ln.startswith("diffuseTexture")]
        if not diff:
            continue
        png = Path(mhmat).parent / Path(diff[0]).name
        meta = pack.get(sid, {})
        words = set(tags) | set(sid.lower().split("_"))
        sex = "female" if "female" in words else ("male" if "male" in words else "unknown")
        rows.append({"id": sid, "png": str(png.relative_to(skins_dir)), "sha256": L.sha256_file(png),
                     "tags": tags, "sex": sex, "license": meta.get("license", "UNKNOWN"),
                     "excluded": bool(EXCLUDE_RE.search(sid + " " + " ".join(tags)))})
    return rows


def face_mean_lab(rgb: np.ndarray, face_mask: np.ndarray) -> list[float]:
    small = L.resize(face_mask, (rgb.shape[1], rgb.shape[0]), cv2.INTER_AREA) > 0.5
    lab = L.to_lab(rgb)
    return [round(float(x), 3) for x in lab[small].mean(0)]


def mirror_uv_pairs(mesh: dict, faces) -> tuple[np.ndarray, np.ndarray]:
    v, lv, luv, st, ct = mesh["vertices"], mesh["loop_vert"], mesh["loop_uv"], mesh["poly_start"], mesh["poly_count"]
    vuv = {}
    for f in faces:
        for k in range(st[f], st[f] + ct[f]):
            vuv.setdefault(int(lv[k]), luv[k])
    fv = np.array(sorted(vuv))
    side = v[fv, 0] > 0.004
    d, j = cKDTree(v[fv] * [-1, 1, 1]).query(v[fv[side]])
    ok = d < 0.002
    return np.array([vuv[i] for i in fv[side][ok]]), np.array([vuv[i] for i in fv[j[ok]]])


def face_asym(rgb: np.ndarray, pairs) -> float:
    # p99 dE between mirrored face vertices: painted bruises, scars and one-sided marks
    lab = L.to_lab(np.clip(L.resize(rgb, (1024, 1024)), 0, 1)).astype(np.float32)
    lab = cv2.GaussianBlur(lab, (0, 0), 2)
    samp = lambda uv: cv2.remap(lab, (uv[:, 0] * 1023).astype(np.float32)[None],
                                ((1 - uv[:, 1]) * 1023).astype(np.float32)[None], cv2.INTER_LINEAR)[0]
    return round(float(np.percentile(np.linalg.norm(samp(pairs[0]) - samp(pairs[1]), axis=1), 99)), 2)


def measure_skins(skins_dir: str, face_mask: np.ndarray, pairs) -> dict:
    prior = {r["sha256"]: r for r in json.loads(BASE_SKINS.read_text())["skins"]} if BASE_SKINS.exists() else {}
    rows = staged_skins(skins_dir)
    for r in rows:
        rgb = L.read_rgb(Path(skins_dir, r["png"]))
        r["faceLab"] = prior[r["sha256"]]["faceLab"] if r["sha256"] in prior else face_mean_lab(rgb, face_mask)
        r["faceAsym"] = face_asym(rgb, pairs)
    table = {"source": "makehuman skins01 + skins02 + system assets + Vitruvian Project light/African (CC0), staged at .openclinxr-local/provider-cache/skins/sources/makehuman-skins01/extracted",
             "measure": "face-region mean CIELAB D65 (sRGB decode) on the minimax_skin face mask, kept from the first "
                        "measurement per sha; faceAsym = p99 mirror-vertex dE, ranking drops > median + 6 MAD",
             "exclusion": EXCLUDE_RE.pattern, "skins": rows}
    L.write_json(BASE_SKINS, table)
    return table


def pick_base(table: dict, skins_dir: str, sex: str, tone_lab) -> dict:
    return rank_bases(table, skins_dir, sex, tone_lab)[0]


AGE_WORDS = {"young", "middleage", "old"}


def age_band(age: float | None) -> str | None:
    return None if age is None else ("young" if age < 30 else "middleage" if age < 60 else "old")


def words(r: dict) -> set[str]:
    return set(r["tags"]) | set(r["id"].lower().replace("middle_aged", "middleage").split("_"))


def rank_bases(table: dict, skins_dir: str, sex: str, tone_lab, age=None) -> list[dict]:
    """Live CC0 skins nearest the tone target first; [0] is the base, [1] the gates'
    known-good alternate."""
    live = []
    for r in table["skins"]:
        if r["excluded"] or r["license"] != "CC0":
            continue
        png = Path(skins_dir, r["png"])
        if not png.exists() or L.sha256_file(png) != r["sha256"]:
            raise SystemExit(f"regions: staged skin {r['id']} missing or sha differs from base-skins.json")
        live.append(r)
    asym = np.array([r["faceAsym"] for r in live if "faceAsym" in r])
    if len(asym):
        med = float(np.median(asym))
        cut = med + 6 * float(np.median(np.abs(asym - med)))
        live = [r for r in live if r.get("faceAsym", 0) <= cut]
    same = [r for r in live if r["sex"] == sex]
    pool = same or live
    band = age_band(age)
    # a skin with no age word is age-unknown, not a mismatch: it stays in the band pool
    aged = [r for r in pool if band and (band in words(r) or not words(r) & AGE_WORDS)]
    pool = aged or pool
    t = np.asarray(tone_lab)
    pool = sorted(pool, key=lambda r: (round(float(np.linalg.norm(np.asarray(r["faceLab"]) - t)), 6), r["id"]))
    out = []
    for row in pool:
        r = dict(row)
        r["sexMatched"] = bool(same)
        r["ageBand"] = band if aged else None
        r["dE"] = round(float(np.linalg.norm(np.asarray(r["faceLab"]) - t)), 3)
        out.append(r)
    return out


def tone_shift(rgb4k: np.ndarray, face_mask: np.ndarray, tone_lab) -> tuple[np.ndarray, list[float]]:
    lab = L.to_lab(rgb4k)
    m = face_mask > 0.5
    delta = np.asarray(tone_lab) - lab[m].mean(0)
    return L.to_rgb(lab + delta), [round(float(x), 4) for x in delta]


# --- stage ----------------------------------------------------------------------------

def run(run_dir: Path) -> dict:
    plan = json.loads((run_dir / "plan.json").read_text())
    mesh = L.load_mesh(run_dir / "base" / "mesh.npz")
    cls = classify_faces(mesh)
    polys = L.face_uv_polys(mesh)
    out = run_dir / "regions"
    out.mkdir(parents=True, exist_ok=True)
    masks = {r: L.raster_faces(polys, f) for r, f in cls["regions"].items()}
    zones = np.maximum(L.raster_faces(polys, cls["zones"]["eyes"]), L.raster_faces(polys, cls["zones"]["lips"]))
    L.write_png(out / "zones.png", zones)
    L.write_png(out / "lips.png", L.raster_faces(polys, cls["zones"]["lips"]))

    skins_dir = str(L.repo_root() / plan["skinsDir"])
    table = json.loads(BASE_SKINS.read_text())
    ranked = rank_bases(table, skins_dir, plan["sex"], plan["toneLab"], plan.get("phenotype", {}).get("age"))
    if plan.get("basePick"):
        ranked = sorted(ranked, key=lambda r: r["id"] != plan["basePick"])
    pick, alt_row = ranked[0], (ranked[1] if len(ranked) > 1 else None)

    def load(row):
        src = L.read_rgb(Path(skins_dir, row["png"]))
        return tone_shift(np.clip(L.resize(src, (L.ATLAS, L.ATLAS)), 0, 1), masks["face"], plan["toneLab"])

    shifted, delta = load(pick)
    alt = load(alt_row)[0] if alt_row else None
    base = run_dir / "base"
    atlas_sha = L.write_png(base / "base-atlas.png", shifted)
    pick.update({"labShift": delta, "atlasSha": atlas_sha, "upsample": "Lanczos 2048->4096"})
    L.write_json(base / "base-pick.json", pick)

    body = L.raster_faces(polys, [f for rs in cls["regions"].values() for f in rs])
    rows = []
    for r in SENT:
        parts = islands(masks[r], r)
        if not parts:
            raise SystemExit(f"regions: region {r} has no island >= {MIN_ISLAND:.0f} texels")
        for k, m in enumerate(parts):
            uid = r if len(parts) == 1 else f"{r}-{k}"
            ys, xs = np.nonzero(m > 0.5)
            box = clamp_box(int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
            size = crop_size(box)
            x0, y0, x1, y1 = box
            crop = np.clip(L.resize(shifted[y0:y1, x0:x1], size), 0, 1)
            guide = draw_guide(m, zones, box, size)
            mask_sha = L.write_png(out / f"{uid}-mask.png", L.feather(m, FEATHER))
            crop_sha = L.write_png(out / f"{uid}-crop.png", crop)
            if alt is not None:
                L.write_png(out / f"{uid}-alt.png", np.clip(L.resize(alt[y0:y1, x0:x1], size), 0, 1))
            guide_sha = L.write_png(out / f"{uid}-guide.png", guide)
            rows.append({"id": uid, "region": r, "texels": int(m.sum()), "bbox": list(box),
                         "cropSize": list(size), "aspect": round(size[0] / size[1], 4),
                         "texelsPerOutputPx": round(max(x1 - x0, y1 - y0) / CROP_LONG, 4),
                         "maskSha": mask_sha, "cropSha": crop_sha, "guideSha": guide_sha})
    L.write_png(out / "body-mask.png", body)
    record = {"regions": rows, "browCutZ": round(cls["brow_cut_z"], 4),
              "zones": {k: len(v) for k, v in cls["zones"].items()}, "basePick": pick["id"],
              "knownGoodAlt": alt_row["id"] if alt_row else None,
              "classifiedFaces": {k: len(v) for k, v in cls["regions"].items()}, "notSent": ["neck"]}
    L.write_json(out / "regions.json", record)
    return record


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run")
    ap.add_argument("--measure-skins", help="skins dir; needs --mesh")
    ap.add_argument("--mesh", help="mesh.npz used for the face mask when measuring skins")
    a = ap.parse_args()
    if a.measure_skins:
        mesh = L.load_mesh(a.mesh)
        cls = classify_faces(mesh)
        face = L.raster_faces(L.face_uv_polys(mesh), cls["regions"]["face"])
        t = measure_skins(a.measure_skins, face, mirror_uv_pairs(mesh, cls["regions"]["face"]))
        L.emit({"stage": "measure-skins", "skins": len(t["skins"])})
        return
    L.emit({"stage": "regions", **run(Path(a.run))})


if __name__ == "__main__":
    main()
