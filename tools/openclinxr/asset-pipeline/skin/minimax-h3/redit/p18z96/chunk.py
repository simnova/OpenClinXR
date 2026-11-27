"""Item 18z96 (copy of p18z94): the partner test set in chunks (the full run stalled twice under machine load).
  python3 redit/p18z94/chunk.py <i> <n>   -> runs chunk i of n through tests.py, log chunk-<i>.log"""
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
files = sorted(subprocess.run(
    ["git", "-C", ROOT, "grep", "-l", "-E", "family-partner-adult|familyPartner|FAMILY_PARTNER|PARTNER_GLB", "--",
     "*.test.ts", "*.test.mts", "*.test.mjs"], capture_output=True, text=True).stdout.split())
i, n = int(sys.argv[1]), int(sys.argv[2])
part = files[i::n]
print(len(files), "files; chunk", i, "has", len(part))
subprocess.run([sys.executable, str(HERE / "tests.py"), f"chunk-{i}.log", *part], check=False)
