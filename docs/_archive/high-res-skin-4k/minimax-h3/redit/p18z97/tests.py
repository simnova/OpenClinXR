"""Item 18z97 (p18z94/tests.py for any actor): run every vitest file naming the actor pattern (or the files given),
in chunk i of n, print failing tests; log to redit/p18z97/<log>.
  python3 redit/p18z97/tests.py <log> <pattern> <i> <n> [files...]"""
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
log, pattern, i, n = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
files = sys.argv[5:] or sorted(subprocess.run(
    ["git", "-C", ROOT, "grep", "-l", "-E", pattern, "--", "*.test.ts", "*.test.mts", "*.test.mjs"],
    capture_output=True, text=True).stdout.split())
part = files[i::n]
print(len(files), "files; chunk", i, "has", len(part))
r = subprocess.run(["pnpm", "exec", "vitest", "run", "--exclude", "**/redit/**", "--exclude", "**/node_modules/**",
                    *part], cwd=ROOT, capture_output=True, text=True)
out = r.stdout + r.stderr
(HERE / log).write_text(out)
for ln in out.splitlines():
    s = re.sub(r"\x1b\[[0-9;]*m", "", ln)
    if re.search(r"^\s*(FAIL|×)|Test Files|Tests  |^(AssertionError|Error|TypeError)", s.strip()) or " FAIL " in s:
        print(s[:400])
