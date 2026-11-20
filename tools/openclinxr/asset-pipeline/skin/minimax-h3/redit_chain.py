"""Rebuild a skin from a recorded chain of $0 steps (no provider calls). Exploratory.

  redit_chain.py --run <run> --chain <chain.json> --out <dir>

chain.json: {"from": "<skin dir relative to run>", "steps": [{"op": ..., ...}, ...]}. Each step
reads the previous step's skin dir and writes <out>/<i>-<op>. Ops: seam_fade, hand_project,
mirror (optional "weight": "prev"), bake (view, sha, srcdir, sigma_px, gain, fine_gain,
normal_share), cover_units (units), band_scale (units, lo, hi, scale), tzone (delta),
lip_detail (seed, lines), full_skin_maps (scalp_gain, scalp_blur, scalp_albedo_fine).
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np

import composite as C
import skinlib as L

HERE = Path(__file__).resolve().parent


def py(*args) -> None:
    r = subprocess.run([sys.executable, *map(str, args)], cwd=HERE, capture_output=True, text=True)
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
    a = ap.parse_args()
    run, out = Path(a.run).resolve(), Path(a.out).resolve()
    chain = json.loads(Path(a.chain).read_text())
    cur = run / chain["from"]
    for i, st in enumerate(chain["steps"]):
        dst = out / f"{i:02d}-{st['op']}"
        op = st["op"]
        if op == "seam_fade":
            py("seam_fade.py", "--run", run, "--src", cur, "--dst", dst)
        elif op == "hand_project":
            py("hand_project.py", "--run", run, "--src", cur, "--dst", dst)
        elif op == "mirror":
            extra = ["--weight", cur / "redit-weight.png"] if st.get("weight") == "prev" else []
            py("mirror_lr.py", "--run", run, "--src", cur, "--dst", dst, *extra)
            if (cur / "coverage.png").exists():
                shutil.copy2(cur / "coverage.png", dst / "coverage.png")
        elif op == "bake":
            sha = next((run / "redit" / "candidates").glob(st["sha"] + "*.png")).stem
            args = ["render_edit.py", "--run", run, "bake", "--view", st["view"], "--sha", sha, "--src", cur,
                    "--dst", dst, "--srcdir", st["srcdir"], "--gain", st.get("gain", 1.0),
                    "--sigma-px", st.get("sigma_px", 0.0), "--normal-share", st.get("normal_share", 1.0)]
            if st.get("keep_lips"):
                args += ["--keep-lips"]
            if st.get("fine_gain") is not None:
                args += ["--fine-gain", st["fine_gain"]]
            py(*args)
        elif op == "tzone":
            py("tzone.py", "--run", run, "--src", cur, "--dst", dst, "--delta", st.get("delta", 0.08))
        elif op == "lip_detail":
            py("lip_detail.py", "--run", run, "--src", cur, "--dst", dst,
               "--seed", st.get("seed", 7), "--lines", st.get("lines", 1.0))
        elif op == "full_skin_maps":
            py("full_skin_maps.py", "--run", run, "--src", cur, "--dst", dst,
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
    L.emit({"final": str(cur)})


if __name__ == "__main__":
    main()
