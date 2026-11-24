"""Ship the byteLineage level's replay output (level_check.py writes <actor>-level.glb) and re-record the sidecar's
outputSha256 in place (same byte count; text edit keeps the formatting). Usage: ship_level.py <actor>"""
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
actor = sys.argv[1]
glb = ROOT / f"apps/ui-xr/public/generated-humanoids/{actor}.glb"
sidecar = glb.with_name(f"{actor}.provenance.json")
new = (Path(__file__).parent / f"{actor}-level.glb").read_bytes()
old_sha, new_sha = hashlib.sha256(glb.read_bytes()).hexdigest(), hashlib.sha256(new).hexdigest()
assert len(new) == glb.stat().st_size
text = sidecar.read_text()
assert text.count(old_sha) == 1, text.count(old_sha)
text = text.replace(old_sha, new_sha)
assert json.loads(text)["outputSha256"] == new_sha
glb.write_bytes(new)
sidecar.write_text(text)
print(actor, old_sha[:12], "->", new_sha[:12])
