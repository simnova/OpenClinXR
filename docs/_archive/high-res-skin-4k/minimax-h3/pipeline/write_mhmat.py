"""Literal MakeSkin .mhmat writer (design step 7).

Run:  write_mhmat.py --dir <dir> --name <name> --license <text>
Texture paths are relative to the .mhmat, which MPFB resolves from the file's directory.
"""
from __future__ import annotations

import argparse
from pathlib import Path

from lib import skinlib as L

TEMPLATE = """name {name}
tag minimax_h3
diffuseTexture albedo.png
normalmapTexture normal.png
roughnessmapTexture roughness.png
roughness 0.55
normalmapIntensity 0.8
sssEnabled True
sssRScale 5.0
sssGScale 2.5
sssBScale 1.0
license {license}
"""


def render(name: str, license: str) -> str:
    for v in (name, license):
        if "\n" in v:
            raise ValueError("mhmat values are single-line")
    return TEMPLATE.format(name=name, license=license)


def write(directory: Path, name: str, license: str) -> Path:
    path = Path(directory) / f"{name}.mhmat"
    path.write_bytes(render(name, license).encode())
    return path


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True)
    ap.add_argument("--name", required=True)
    ap.add_argument("--license", required=True)
    a = ap.parse_args()
    p = write(Path(a.dir), a.name, a.license)
    L.emit({"stage": "mhmat", "path": str(p), "sha256": L.sha256_file(p)})


if __name__ == "__main__":
    main()
