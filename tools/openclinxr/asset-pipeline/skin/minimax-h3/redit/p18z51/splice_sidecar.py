"""Re-apply apply_vitruvian_eye_texture.py's sidecar change onto the HEAD text, keeping its formatting.
The tool re-encodes with json.dumps (number literals and hand-wrapped blocks change). This keeps HEAD's
bytes and edits only the top-level outputSha256/outputBytes lines and appends the swap block after
vitruvianEyeSwapR2. Asserts the result parses to the tool's JSON. Usage: python3 splice_sidecar.py <sidecar> <block-key>"""
import json
import re
import subprocess
import sys
from pathlib import Path

path, key = Path(sys.argv[1]).resolve(), sys.argv[2]
want = json.loads(path.read_text())
rel = subprocess.run(["git", "ls-files", "--full-name", str(path)], capture_output=True, text=True, check=True,
                     cwd=path.parent).stdout.strip()
text = subprocess.run(["git", "show", f"HEAD:{rel}"], capture_output=True, text=True, check=True,
                      cwd=path.parent).stdout
ind = " " * len(re.search(r'\n( +)"', text).group(1))
head = json.loads(text)
for k in ("outputSha256", "outputBytes"):
    old = json.dumps(head[k])
    pat = f'\n{ind}"{k}": {old},'
    assert text.count(pat) == 1, (k, text.count(pat))
    text = text.replace(pat, f'\n{ind}"{k}": {json.dumps(want[k])},')
m = re.search(rf'\n{ind}"vitruvianEyeSwapR2": {{.*?\n{ind}}}', text, re.S)
block = json.dumps({key: want[key]}, indent=len(ind), ensure_ascii=False)[1:-2].rstrip()
block = "\n".join(ind + ln[len(ind):] if ln.startswith(ind) else ln for ln in block.split("\n"))
text = text[:m.end()] + "," + block + text[m.end():]
assert json.loads(text) == want, "spliced sidecar differs from the tool's JSON"
path.write_text(text)
print(path, "ok")
