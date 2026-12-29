"""Item 18z94 (p18z92/tests.py with redit/** excluded: vitest file args are substring filters and p18z92/mine/ holds
a copy of a test): run every vitest file that names the partner (or the files given), print failing tests.
  python3 redit/p18z94/tests.py <log name> [files...] -> redit/p18z94/<log name>"""
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
files = sys.argv[2:] or subprocess.run(
    ["git", "-C", ROOT, "grep", "-l", "-E", "family-partner-adult|familyPartner|FAMILY_PARTNER|PARTNER_GLB", "--",
     "*.test.ts", "*.test.mts", "*.test.mjs"], capture_output=True, text=True).stdout.split()
r = subprocess.run(["pnpm", "exec", "vitest", "run", "--exclude", "**/redit/**", "--exclude", "**/node_modules/**",
                    *files], cwd=ROOT, capture_output=True, text=True)
out = r.stdout + r.stderr
(HERE / sys.argv[1]).write_text(out)
for ln in out.splitlines():
    s = re.sub(r"\x1b\[[0-9;]*m", "", ln)
    if re.search(r"^\s*(FAIL|×)|Test Files|Tests  |^(AssertionError|Error|TypeError)", s.strip()) or " FAIL " in s:
        print(s[:300])
