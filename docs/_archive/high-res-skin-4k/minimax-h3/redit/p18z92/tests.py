"""Item 18z92 (p18z87/tests.py for the partner): run every vitest file that names the partner (or the files given)
and print failing tests with their first error line.
  python3 redit/p18z92/tests.py [files...] -> redit/p18z92/tests.log"""
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
files = sys.argv[1:] or subprocess.run(
    ["git", "-C", ROOT, "grep", "-l", "-E", "family-partner-adult|familyPartner|FAMILY_PARTNER|PARTNER_GLB", "--",
     "*.test.ts", "*.test.mts", "*.test.mjs"], capture_output=True, text=True).stdout.split()
r = subprocess.run(["pnpm", "exec", "vitest", "run", *files], cwd=ROOT, capture_output=True, text=True)
out = r.stdout + r.stderr
(HERE / "tests.log").write_text(out)
for ln in out.splitlines():
    s = re.sub(r"\x1b\[[0-9;]*m", "", ln)
    if re.search(r"^\s*(FAIL|×)|Test Files|Tests  |^(AssertionError|Error|TypeError)", s.strip()) or " FAIL " in s:
        print(s[:300])
