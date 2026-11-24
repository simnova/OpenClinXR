"""Eye-image sha12 of every shipped GLB (same reader as apply_vitruvian_eye_texture.py)."""
import hashlib
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
sys.path.insert(0, str(ROOT / "tools/openclinxr/asset-pipeline/eyes"))
from apply_vitruvian_eye_texture import find_eye_image, read_glb  # noqa: E402

for glb in sorted((ROOT / "apps/ui-xr/public/generated-humanoids").glob("*.glb")):
    doc, b = read_glb(glb)
    try:
        i, _ = find_eye_image(doc)
    except RuntimeError as e:
        print(glb.stem, "-", e)
        continue
    v = doc["bufferViews"][doc["images"][i]["bufferView"]]
    s = v.get("byteOffset", 0)
    print(glb.stem, doc["images"][i].get("name"), hashlib.sha256(b[s:s + v["byteLength"]]).hexdigest()[:12])
