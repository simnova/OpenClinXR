"""Compare the MPFB basemesh UV layout across two installs (design risk "toolchain mismatch").

Run:  uv_parity.py --a <mpfb-ext-dir> --b <mpfb-ext-dir> --out <json>

Each install's data/3dobjs/base.obj is parsed: the `vt` array (float64) and every face's
UV-index loop. Parity holds when both arrays are equal element for element; a differing file
hash with equal arrays still passes (whitespace, comments). Writes one JSON line to stdout.
"""
from __future__ import annotations

import argparse
import re
import tomllib
from pathlib import Path

import numpy as np

from lib import skinlib as L


def read_obj_uv(path: Path) -> tuple[np.ndarray, list[tuple[int, ...]]]:
    vt: list[tuple[float, float]] = []
    faces: list[tuple[int, ...]] = []
    with path.open(encoding="utf-8") as fh:
        for line in fh:
            if line.startswith("vt "):
                u, v = line.split()[1:3]
                vt.append((float(u), float(v)))
            elif line.startswith("f "):
                faces.append(tuple(int(tok.split("/")[1]) for tok in line.split()[1:]))
    return np.asarray(vt, np.float64), faces


def install(ext: Path) -> dict:
    obj = ext / "data" / "3dobjs" / "base.obj"
    manifest = tomllib.loads((ext / "blender_manifest.toml").read_text())
    blender = re.search(r"Blender/([0-9.]+)/", str(ext))
    vt, faces = read_obj_uv(obj)
    return {"path": str(obj), "blender": blender.group(1) if blender else None,
            "mpfb": manifest.get("version"), "sha256": L.sha256_file(obj),
            "vt": vt, "faces": faces}


def run(a: Path, b: Path) -> dict:
    ia, ib = install(a), install(b)
    same_vt = ia["vt"].shape == ib["vt"].shape and bool(np.array_equal(ia["vt"], ib["vt"]))
    same_faces = ia["faces"] == ib["faces"]
    max_dv = float(np.abs(ia["vt"] - ib["vt"]).max()) if ia["vt"].shape == ib["vt"].shape else None
    strip = lambda i: {k: v for k, v in i.items() if k not in {"vt", "faces"}} | {  # noqa: E731
        "uvCount": len(i["vt"]), "faceCount": len(i["faces"])}
    return {"stage": "uv_parity", "parity": same_vt and same_faces, "uvArraysEqual": same_vt,
            "faceUvLoopsEqual": same_faces, "maxUvDelta": max_dv,
            "fileHashEqual": ia["sha256"] == ib["sha256"], "a": strip(ia), "b": strip(ib)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--a", required=True)
    ap.add_argument("--b", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    rec = run(Path(args.a), Path(args.b))
    L.write_json(Path(args.out), rec)
    L.emit(rec)


if __name__ == "__main__":
    main()
