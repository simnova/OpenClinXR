"""Item 18z87: regenerate the teeth-seat measure json through its producer (the test's OPENCLINXR_WRITE_SEAT_MEASURE
path), then print its diff.
  python3 redit/p18z87/seat.py   (from the station dir)"""
import os
import subprocess

ROOT = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
T = "packages/openclinxr/stations/humanoid-bake-evidence/src/humanoid-bake/the-physician-teeth-seat-in-its-mouth"
r = subprocess.run(["pnpm", "exec", "vitest", "run", f"{T}.test.ts"], cwd=ROOT, capture_output=True, text=True,
                   env={**os.environ, "OPENCLINXR_WRITE_SEAT_MEASURE": "1"})
print("\n".join(ln for ln in r.stdout.splitlines() if "Tests " in ln or "Test Files" in ln))
print(subprocess.run(["git", "-C", ROOT, "diff", f"{T}.measure.json"], capture_output=True, text=True).stdout)
