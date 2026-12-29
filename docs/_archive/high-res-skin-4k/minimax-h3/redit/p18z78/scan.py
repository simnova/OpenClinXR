"""Item 18z78: roughnessFactor of every mat_makeclothes_library_eyes* material in each shipped GLB.
  python3 redit/p18z78/scan.py   (from the station dir)"""
import json
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
for glb in sorted((ROOT / "apps/ui-xr/public/generated-humanoids").glob("*.glb")):
    b = glb.read_bytes()
    n = struct.unpack_from("<I", b, 12)[0]
    g = json.loads(b[20:20 + n])
    rs = sorted({round(m.get("pbrMetallicRoughness", {}).get("roughnessFactor", 1.0), 3)
                 for m in g.get("materials", []) if "library_eyes" in m.get("name", "")})
    side = glb.with_suffix(".provenance.json")
    swap = "no-sidecar"
    if side.is_file():
        swap = "swapR2" if "vitruvianEyeSwapR2" in json.loads(side.read_text()) else "no-swap"
    print(f"{glb.stem}\t{rs if rs else 'no-eye-material'}\t{swap}")
