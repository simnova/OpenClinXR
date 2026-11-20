"""Round 3 runner (design "Round 3"). Exploratory and minimal: one script, no TS stage.

  round3.py --src <run3> --run <run6> setup        copy base/regions/control, recompute bounds
  round3.py --run <run6> mask                      genital mask + greyed 2048 atlas for E6a
  round3.py --run <run6> checks                    $0 checks (unedited crop gain, defaced crop)
  round3.py --run <run6> send [--arms E0,E1,...]   live calls (spend guard: plan maxUsd)
  round3.py --run <run6> score                     gates + gain per candidate, grade sheets
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import cv2
import numpy as np

import gates as G
import generate as GEN
import openrouter_images as OR
import prompts
import skinlib as L

REF_LONG = 1024
MAX_USD = 2.40
ARMS = {  # arm: (unit, rotate, deface, guide, n)
    "E0": ("face", False, False, False, 8),
    "E1": ("face", True, False, False, 8),
    "E2": ("face", True, True, False, 8),
    "E3": ("face", True, False, True, 8),
    "E4": ("forearm_hand_L-1", False, False, False, 4),
    "E5": ("forearm_hand_L-0", False, False, False, 4),
    "E4r": ("forearm_hand_L-1", False, False, False, 8),  # stop rule: one G2b pick in E4 -> repeat at n=8
}
SWATCHES = ("cheek", "forearm", "hand")
GENITAL_GREY = 0.5


def rows(run: Path) -> dict:
    return {r["id"]: r for r in json.loads((run / "regions" / "regions.json").read_text())["regions"]}


def setup(src: Path, run: Path) -> dict:
    run.mkdir(parents=True, exist_ok=False)
    for d in ("base", "regions", "control"):
        shutil.copytree(src / d, run / d, ignore=shutil.ignore_patterns("shading-proxy*.npy"))
    plan = json.loads((src / "plan.json").read_text())
    plan.update({"maxUsd": MAX_USD, "round": 3})
    L.write_json(run / "plan.json", plan)
    (run / "PROVENANCE.txt").write_text(f"base, regions, control copied from {src}; bounds recomputed "
                                        "with the n.z leak proxy (Round 3 change 8).\n")
    units = G.load_units(run)
    bounds = {u.id: G.columns(u) for u in units}
    for u in units:  # detail-gain floor: max(round trip, alt-CC0)
        trip = G.detail_gain(u, G.known_good(u))
        alt = G.detail_gain(u, u.alt) if u.alt is not None else trip
        bounds[u.id]["detailGain"] = {"roundTrip": round(trip, 4), "altCC0": round(alt, 4),
                                      "floor": round(max(trip, alt, 1.0), 4)}
    L.write_json(run / "gates.json", {"bounds": bounds, "routes": {}})
    return {"bounds": bounds}


def genital_mask(run: Path) -> np.ndarray:
    """Front crotch faces by position (hm08 has no genital group in mesh.npz): body vertices with
    |x| < 9 cm, from 2 cm below to 14 cm above the midline crotch point, front half; dilated 24 texels."""
    mesh = L.load_mesh(run / "base" / "mesh.npz")
    v = mesh["vertices"]
    names = [str(n) for n in mesh["weight_names"]]
    body = mesh["weights"][:, names.index("body")] > 0.5
    mid = body & (np.abs(v[:, 0]) < 0.01) & (v[:, 2] > 0.5) & (v[:, 2] < 1.1)
    zc = float(v[mid, 2].min())
    yc = float(v[body & (np.abs(v[:, 2] - zc - 0.06) < 0.03), 1].mean())
    sel = body & (np.abs(v[:, 0]) < 0.09) & (v[:, 2] > zc - 0.02) & (v[:, 2] < zc + 0.14) & (v[:, 1] < yc + 0.01)
    lv = mesh["loop_vert"]
    faces = [f for f, (s, c) in enumerate(zip(mesh["poly_start"].tolist(), mesh["poly_count"].tolist()))
             if sel[lv[s:s + c]].all()]
    polys = L.face_uv_polys(mesh)
    m = L.dilate(L.raster_faces(polys, faces), 24)
    # The CC0 atlas also paints proxy textures (genital proxy among them) into the unused wedge
    # between the leg islands; the body mesh maps nothing there. Grey that wedge too.
    cov = L.raster_faces(polys, list(range(len(polys))))
    wedge = np.zeros_like(m)
    wedge[2500:3420, 900:2200] = 1.0
    m = np.maximum(m, wedge * (cov < 0.5))
    return m, {"crotchZ": zc, "frontY": yc, "faces": len(faces)}


def mask(run: Path) -> dict:
    m, info = genital_mask(run)
    L.write_png(run / "regions" / "genital-mask.png", m)
    atlas = L.read_rgb(run / "base" / "base-atlas.png")
    atlas[m > 0.5] = GENITAL_GREY
    small = np.clip(L.resize(atlas, (2048, 2048), cv2.INTER_AREA), 0, 1)
    (run / "e6a").mkdir(exist_ok=True)
    sha = L.write_png(run / "e6a" / "atlas-2048-grey.png", small)
    ys, xs = np.nonzero(m > 0.5)
    return {**info, "texels": int((m > 0.5).sum()), "bbox": [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())],
            "atlasSha": sha}


def deface(run: Path, row: dict, crop: np.ndarray) -> np.ndarray:
    x0, y0, x1, y1 = row["bbox"]
    z = L.read_gray(run / "regions" / "zones.png")[y0:y1, x0:x1]
    z = L.resize(z, tuple(row["cropSize"]), cv2.INTER_NEAREST) > 0.5
    tpp = float(row["texelsPerOutputPx"])
    z = L.dilate(z.astype(np.float64), max(1, int(round(G.ZONE_DILATE / tpp))))
    img8 = np.round(np.clip(crop, 0, 1)[..., ::-1] * 255).astype(np.uint8)
    out = cv2.inpaint(img8, (z > 0.5).astype(np.uint8) * 255, max(1, int(round(8 / tpp))), cv2.INPAINT_TELEA)
    return out[..., ::-1].astype(np.float64) / 255.0


def png(rgb: np.ndarray, long_side: int | None = None) -> bytes:
    h, w = rgb.shape[:2]
    if long_side:
        k = long_side / max(w, h)
        rgb = np.clip(L.resize(rgb, (max(1, round(w * k)), max(1, round(h * k))), cv2.INTER_AREA), 0, 1)
    ok, buf = cv2.imencode(".png", np.round(rgb[..., ::-1] * 255).astype(np.uint8))
    assert ok
    return buf.tobytes()


def arm_refs(run: Path, arm: str) -> tuple[list[bytes], tuple[int, int]]:
    unit, rot, dfc, guide, _ = ARMS[arm]
    row = rows(run)[unit]
    crop = L.read_rgb(run / "regions" / f"{unit}-crop.png")
    if dfc:
        crop = deface(run, row, crop)
    imgs = [crop] + ([L.read_rgb(run / "regions" / f"{unit}-guide.png")] if guide else [])
    if rot:
        imgs = [cv2.rotate(i.astype(np.float32), cv2.ROTATE_90_CLOCKWISE).astype(np.float64) for i in imgs]
    h, w = imgs[0].shape[:2]
    return [png(i, REF_LONG) for i in imgs], (w, h)


def send(run: Path, arms: list[str]) -> dict:
    plan = json.loads((run / "plan.json").read_text())
    ph, sex, out = plan["phenotype"], plan["sex"], {}
    tr = OR.LiveTransport()

    def go(call_id, route, unit, body, refs):
        if GEN.spent(run) + GEN.worst_call(body["n"], refs, body["resolution"]) > MAX_USD:
            out[call_id] = "skipped: spend cap"
            return
        rec = OR.generate(body, tr, run, call_id=call_id, route=route, unit=unit)
        out[call_id] = {"status": rec["status"], "images": len(rec["images"]), "http": rec["httpStatus"]}

    for arm in arms:
        if arm in ARMS:
            unit, rot, _, guide, n = ARMS[arm]
            refs, (w, h) = arm_refs(run, arm)
            text = prompts.r3_edit_prompt(ph, sex, rows(run)[unit]["region"], guide, rot)
            go(f"R3-{arm}", arm, unit, OR.build_request(text, refs, n=n, resolution="1K",
                                                         aspect=OR.nearest_aspect(w, h)), len(refs))
        elif arm == "E6a":
            ref = (run / "e6a" / "atlas-2048-grey.png").read_bytes()
            go("R3-E6a", "E6a", "atlas", OR.build_request(prompts.r3_atlas_prompt(ph, sex), [ref], n=4,
                                                         resolution="2K", aspect="1:1"), 1)
        elif arm == "S":
            for part in SWATCHES:
                go(f"R3-S-{part}", "S", part, OR.build_request(prompts.r3_swatch_prompt(ph, sex, part), [],
                                                              n=4, resolution="1K", aspect="1:1"), 0)
    out["spentUsd"] = round(GEN.spent(run), 4)
    return out


def unit_view(run: Path, meta: dict, row: dict) -> np.ndarray:
    """Candidate in the unit's crop frame (rotated back; E6a cropped from the atlas)."""
    img = L.read_rgb(run / "candidates" / f"{meta['sha256']}.png")
    if meta["route"] == "E6a":
        x0, y0, x1, y1 = row["bbox"]
        img = L.resize(img, (L.ATLAS, L.ATLAS))[y0:y1, x0:x1]
    elif meta["route"] in ARMS and ARMS[meta["route"]][1]:
        img = cv2.rotate(img.astype(np.float32), cv2.ROTATE_90_COUNTERCLOCKWISE).astype(np.float64)
    return np.clip(L.resize(img, tuple(row["cropSize"])), 0, 1)


def score(run: Path) -> dict:
    gpath = run / "gates.json"
    gj = json.loads(gpath.read_text())
    units = {u.id: u for u in G.load_units(run)}
    table, summary = {}, {}
    for meta_p in sorted((run / "candidates").glob("*.json")):
        meta = json.loads(meta_p.read_text())
        route = meta["route"]
        targets = list(units) if route == "E6a" else ([meta["unit"]] if meta["unit"] in units else [])
        for uid in targets:
            u, b = units[uid], gj["bounds"][uid]
            v = G.score(u, unit_view(run, meta, u.row))
            v["sha"] = meta["sha256"]
            v["gainOk"] = v["detailGain"] > b["detailGain"]["floor"]
            v["gates"] = G.passes(v, b)
            v["pass"] = bool(v["gates"] and v["gainOk"])
            table.setdefault(route, {}).setdefault(uid, []).append(v)
    for route, us in table.items():
        old = gj["routes"].get(route, {})
        gj["routes"][route] = {uid: {**{k: v for k, v in old.get(uid, {}).items() if k in ("pick", "gradePass")},
                                     "candidates": rs, "gatePass": [r["sha"] for r in rs if r["pass"]]}
                               for uid, rs in us.items()}
        for d in gj["routes"][route].values():
            d.setdefault("pick", None)
        summary[route] = {uid: f"{sum(r['pass'] for r in rs)}/{len(rs)}" for uid, rs in us.items()}
    L.write_json(gpath, gj)
    sheets(run, table, units)
    return summary


def sheets(run: Path, table: dict, units: dict) -> None:
    """One sheet per route and unit: base crop, then each candidate in crop frame, native size."""
    d = run / "grade"
    d.mkdir(exist_ok=True)
    cands = run / "candidates"
    for route, us in table.items():
        for uid, rs in us.items():
            u = units[uid]
            row = u.row
            tiles = [u.base] + [unit_view(run, json.loads((cands / f"{r['sha']}.json").read_text()), row) for r in rs]
            L.write_png(d / f"{route}-{uid}.png", np.concatenate(tiles, axis=1))


def checks(run: Path) -> dict:
    """$0: the unedited crop must fail the gain floor on each unit; a defaced crop must change only
    inside the dilated zones."""
    gj = json.loads((run / "gates.json").read_text())
    out = {}
    for u in G.load_units(run):
        if u.id not in ("face", "forearm_hand_L-1", "forearm_hand_L-0"):
            continue
        g = G.detail_gain(u, u.base)
        out[u.id] = {"uneditedGain": round(g, 4), "floor": gj["bounds"][u.id]["detailGain"]["floor"],
                     "uneditedFails": g <= gj["bounds"][u.id]["detailGain"]["floor"]}
    row = rows(run)["face"]
    crop = L.read_rgb(run / "regions" / "face-crop.png")
    dfc = deface(run, row, crop)
    L.write_png(run / "e6a" / "face-defaced.png", dfc) if (run / "e6a").exists() else None
    out["defacedChangedPx"] = int((np.abs(dfc - crop).max(-1) > 2 / 255).sum())
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("step", choices=["setup", "mask", "checks", "send", "score"])
    ap.add_argument("--run", required=True)
    ap.add_argument("--src")
    ap.add_argument("--arms", default="E0,E1,E2,E3,E4,E5,E6a,S")
    a = ap.parse_args()
    run = Path(a.run)
    if a.step == "setup":
        L.emit(setup(Path(a.src), run))
    elif a.step == "mask":
        L.emit(mask(run))
    elif a.step == "checks":
        L.emit(checks(run))
    elif a.step == "send":
        L.emit(send(run, a.arms.split(",")))
    else:
        L.emit(score(run))


if __name__ == "__main__":
    main()
