"""Item 18z59 control: HEAD's Kevin and physician GLBs twice (ctl/<actor>-before.glb and ctl/<actor>.glb, byte-identical)
so a glb-grade run measures the renderer's own run-to-run eye-box noise."""
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
out = Path(__file__).parent / "ctl"
out.mkdir(exist_ok=True)
for a in ["mpfb-peds-nurse-kevin", "mpfb-clinical-physician-adult"]:
    b = subprocess.run(["git", "-C", str(ROOT), "show", f"HEAD:apps/ui-xr/public/generated-humanoids/{a}.glb"],
                       capture_output=True, check=True).stdout
    (out / f"{a}-before.glb").write_bytes(b)
    (out / f"{a}.glb").write_bytes(b)
