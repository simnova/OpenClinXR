"""Item 18z88: does the #695 meshopt step reproduce the partner's decimated body from her pre-#695 bytes.
  python3 redit/p18z88/control695.py   (from the station dir)
Runs optimize_glb_meshopt.mjs --simplify-ratio 0.4 --simplify-error 0.001 --simplify-only on 0f1d0b9c6^ and
compares every body-mesh accessor with 0f1d0b9c6 (p18z85/levels.py hashes)."""
import importlib.util
import os
import subprocess
from pathlib import Path

spec = importlib.util.spec_from_file_location("lv", Path(__file__).parents[1] / "p18z85" / "levels.py")
lv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lv)
GLB = "apps/ui-xr/public/generated-humanoids/mpfb-family-partner-adult.glb"
D = Path(__file__).parent / "glb"
D.mkdir(exist_ok=True)
pre, out = D / "partner-pre695.glb", D / "partner-ctl695.glb"
pre.write_bytes(lv.git("show", f"0f1d0b9c6^:{GLB}"))
subprocess.run(["node", "tools/openclinxr/asset-pipeline/anny/optimize_glb_meshopt.mjs", "--input", str(pre),
                "--output", str(out), "--report", str(D / "ctl695-report.json"), "--simplify-ratio", "0.4",
                "--simplify-error", "0.001", "--simplify-only"], cwd=lv.ROOT, check=True,
               env={**os.environ, "MISE_EXEC_AUTO_INSTALL": "false"})
a, b = lv.body_hashes(out.read_bytes()), lv.body_hashes(lv.git("show", f"0f1d0b9c6:{GLB}"))
diff = sorted(k for k in set(a) | set(b) if a.get(k) != b.get(k))
print("body accessors", len(b), "differ", len(diff))
for k in diff[:12]:
    print(" ", k, a.get(k), b.get(k))
