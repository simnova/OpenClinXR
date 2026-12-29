"""Item 18z59: write HEAD's four GLBs to redit/p18z59/<actor>-before.glb (untracked) for the glb-grade A/B."""
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
for a in ["mpfb-peds-nurse-kevin", "mpfb-ob-patient-aisha", "mpfb-family-partner-adult", "mpfb-clinical-physician-adult"]:
    b = subprocess.run(["git", "-C", str(ROOT), "show", f"HEAD:apps/ui-xr/public/generated-humanoids/{a}.glb"],
                       capture_output=True, check=True).stdout
    (Path(__file__).parent / f"{a}-before.glb").write_bytes(b)
