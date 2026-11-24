"""Rebuild a skin from a recorded chain of $0 steps (no provider calls). Exploratory.

  python3 -m optimise.redit_chain --run <run> --chain <chain.json> --out <dir>

chain.json: {"from": "<skin dir relative to run>", "steps": [{"op": ..., ...}, ...]}. Each step
reads the previous step's skin dir and writes <out>/<i>-<op>. Ops: seam_fade (optional unit, other, cm), hand_project,
mirror (optional "weight": "prev"), bake (view, sha, srcdir, sigma_px, gain, fine_gain,
normal_share, brow_dark, brow_dilate, scalp_mm, facing), cover_units (units), band_scale (units, lo, hi, scale), tzone (delta),
lip_detail (seed, lines, vermilion), full_skin_maps (scalp_gain, scalp_blur, scalp_albedo_fine); SCRIPT_OPS take
their CLI flags as keys (dict values go to a JSON file, canthus "sclera" is written as sclera.json; a string "@<i>"
is the absolute path of this build's step-<i> output, e.g. normal_delta "base": "@11").
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

from pipeline import composite as C
from lib import skinlib as L
from lib.paths import STATION

HERE = STATION
SCRIPT_OPS = {"eyelid_clean", "pore_map", "face_sheen", "canthus", "crease_clean", "normal_lowband", "island_lowpass", "normal_base", "highlight_clean", "normal_delta", "side_lowband", "edge_lowband", "palm_blend", "body_tone", "uv_pad", "knee_crease"}


def script_op(op: str, st: dict, run: Path, cur: Path, dst: Path) -> None:
    args = []
    for k, raw in st.items():
        if k in {"op", "sclera"}:
            continue
        v = raw
        if isinstance(raw, str) and raw[:1] == "@" and raw[1:].isdigit():   # "@11": this build's step-11 output
            v = next(q for q in dst.parent.glob(f"{int(raw[1:]):02d}-*") if q.is_dir())
        if isinstance(raw, dict):
            f = dst.parent / f"{dst.name}-{k}.json"
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_text(json.dumps(raw))
            v = f
        if isinstance(v, bool):
            args += [f"--{k.replace('_', '-')}"] if v else []
            continue
        args += [f"--{k.replace('_', '-')}", *(v if isinstance(v, list) else [v])]
    py(f"ops.{op}", "--run", run, "--src", cur, "--dst", dst, *args)
    if "sclera" in st:
        (dst / "sclera.json").write_text(json.dumps(st["sclera"]))


def py(*args) -> None:
    r = subprocess.run([sys.executable, "-m", *map(str, args)], cwd=HERE, capture_output=True, text=True, check=False)
    if r.returncode:
        raise SystemExit(r.stdout[-2000:] + r.stderr[-2000:])


def copy_skin(src: Path, dst: Path) -> None:
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.iterdir():
        shutil.copy2(p, dst / p.name)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--chain", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--check", help="skin dir the chain must reproduce; exits 1 on any map difference")
    a = ap.parse_args()
    run, out = Path(a.run).resolve(), Path(a.out).resolve()
    chain = json.loads(Path(a.chain).read_text(encoding="utf-8"))
    cur = run / chain["from"]
    for i, st in enumerate(chain["steps"]):
        dst = out / f"{i:02d}-{st['op']}"
        op = st["op"]
        if op in SCRIPT_OPS:
            script_op(op, st, run, cur, dst)
        elif op == "seam_fade":
            py("ops.seam_fade", "--run", run, "--src", cur, "--dst", dst,
               *[x for k in ("unit", "other", "cm") if k in st for x in (f"--{k}", st[k])],
               *(["--local"] if st.get("local") else []))
        elif op == "hand_project":
            py("ops.hand_project", "--run", run, "--src", cur, "--dst", dst)
        elif op == "mirror":
            extra = ["--weight", cur / "redit-weight.png"] if st.get("weight") == "prev" else []
            py("ops.mirror_lr", "--run", run, "--src", cur, "--dst", dst, *extra)
            if (cur / "coverage.png").exists():
                shutil.copy2(cur / "coverage.png", dst / "coverage.png")
        elif op == "bake":
            sha = next((run / "redit" / "candidates").glob(st["sha"] + "*.png")).stem
            args = ["provider.render_edit", "--run", run, "bake", "--view", st["view"], "--sha", sha, "--src", cur,
                    "--dst", dst, "--srcdir", st["srcdir"], "--gain", st.get("gain", 1.0),
                    "--sigma-px", st.get("sigma_px", 0.0), "--normal-share", st.get("normal_share", 1.0)]
            if st.get("keep_lips"):
                args += ["--keep-lips"]
            if st.get("fine_gain") is not None:
                args += ["--fine-gain", st["fine_gain"]]
            for k in ("brow_dark", "brow_dilate", "scalp_mm"):
                if st.get(k) is not None:
                    args += [f"--{k.replace('_', '-')}", st[k]]
            if st.get("facing") is not None:
                args += ["--facing", *st["facing"]]
            py(*args)
        elif op == "tzone":
            py("ops.tzone", "--run", run, "--src", cur, "--dst", dst, "--delta", st.get("delta", 0.08))
        elif op == "lip_detail":
            py("ops.lip_detail", "--run", run, "--src", cur, "--dst", dst,
               "--seed", st.get("seed", 7), "--lines", st.get("lines", 1.0), "--vermilion", st.get("vermilion", "auto"))
        elif op == "full_skin_maps":
            py("ops.full_skin_maps", "--run", run, "--src", cur, "--dst", dst,
               "--scalp-gain", st.get("scalp_gain", 1.0), "--scalp-blur", st.get("scalp_blur", 0.0),
               "--scalp-albedo-fine", st.get("scalp_albedo_fine", 1.0))
        elif op == "cover_units":
            copy_skin(cur, dst)
            cov = L.read_gray(cur / "coverage.png") if (cur / "coverage.png").exists() else 0.0
            for u in st["units"]:
                cov = np.maximum(cov, L.read_gray(run / "regions" / f"{u}-mask.png"))
            L.write_png(dst / "coverage.png", cov)
        elif op == "band_scale":
            copy_skin(cur, dst)
            m = np.max([L.read_gray(run / "regions" / f"{u}-mask.png") for u in st["units"]], axis=0)
            lab = L.to_lab(L.read_rgb(cur / "albedo.png"))
            band = L.gauss(lab, st["lo"]) - L.gauss(lab, st["hi"])
            alb = np.clip(L.to_rgb(lab - (1 - st["scale"]) * m[..., None] * band), 0, 1)
            L.write_png(dst / "albedo.png", alb)
            body = L.read_gray(run / "regions" / "body-mask.png")
            mesh = L.load_mesh(run / "base" / "mesh.npz")
            tex = C.texel_size(mesh, body.shape[0])
            s = C.normal_scale(L.read_rgb(run / "base" / "base-atlas.png"), body, tex)
            n_new, r_new = C.derive_maps(alb, body, L.read_gray(run / "regions" / "lips.png"), s, tex)
            inside = m > 0.01
            L.write_png(dst / "normal.png", np.where(inside[..., None], n_new, L.read_rgb(cur / "normal.png")))
            L.write_png(dst / "roughness.png", np.where(inside, r_new, L.read_gray(cur / "roughness.png")))
        else:
            raise SystemExit(f"redit_chain: unknown op {op}")
        print(json.dumps({"step": i, "op": op, "dst": str(dst)}), flush=True)
        cur = dst
    if a.check:
        ref = Path(a.check).resolve()
        diff = {}
        for p in sorted(ref.glob("*.png")):
            q = cur / p.name
            if not q.exists():
                diff[p.name] = "missing"
                continue
            x, y = np.asarray(Image.open(p), np.int16), np.asarray(Image.open(q), np.int16)
            d = np.abs(x - y) if x.shape == y.shape else None
            if d is None or d.max():
                diff[p.name] = "shape" if d is None else {"max": int(d.max()), "texels": int((d.reshape(d.shape[0], d.shape[1], -1).max(2) > 0).sum())}
        L.emit({"final": str(cur), "check": str(ref), "differs": diff})
        raise SystemExit(1 if diff else 0)
    L.emit({"final": str(cur)})


if __name__ == "__main__":
    main()
