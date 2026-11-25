"""Item 18z82: eye image name, eye roughness and sidecar iris fields of the 18z78 unswapped GLBs.
  python3 redit/p18z82/scan.py   (from the station dir)"""
import json
import re
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
GH = ROOT / "apps/ui-xr/public/generated-humanoids"
NAMES = ["mpfb-clinical-nurse-adult", "mpfb-gown-adult-patient", "mpfb-gown-ed-robert-hayes", "mpfb-gown-inspect",
         "mpfb-peds-parent-aisha", "mpfb-peds-patient-child", "mpfb-street-adult-male", "mpfb-viseme-inspect"]
for n in NAMES:
    b = (GH / f"{n}.glb").read_bytes()
    g = json.loads(b[20:20 + struct.unpack_from("<I", b, 12)[0]])
    eyes = []
    for m in g.get("materials", []):
        if "eye" not in m.get("name", "").lower():
            continue
        pbr = m.get("pbrMetallicRoughness", {})
        ti = pbr.get("baseColorTexture", {}).get("index")
        img = g["images"][g["textures"][ti]["source"]].get("name") if ti is not None else None
        eyes.append((m["name"], img, pbr.get("roughnessFactor")))
    sc = GH / f"{n}.provenance.json"
    txt = sc.read_text() if sc.is_file() else ""
    iris = sorted(set(re.findall(r'"(?:eyeIris\w*|irisColou?r\w*|eye_?colou?r\w*|eyeColou?r\w*)"\s*:\s*"([^"]+)"', txt)))
    print(n, len(b), eyes, "sidecar-iris:", iris)
