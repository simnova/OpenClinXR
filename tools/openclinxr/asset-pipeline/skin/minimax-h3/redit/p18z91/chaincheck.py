"""Item 18z91: humanoid-chain/body_recon.py output through the #695 meshopt step equals 0f460d098's body.
  python3 redit/p18z91/chaincheck.py   (from redit/p18z91)"""
import os
import subprocess
import sys

import prove
import split

D = (prove.HERE / "glb").resolve()
pre, out = D / "partner-chainrecon.glb", D / "partner-chainrecon-ctl.glb"
subprocess.run([sys.executable, "-I", "tools/openclinxr/asset-pipeline/humanoid-chain/body_recon.py", "--map",
                "tools/openclinxr/asset-pipeline/humanoid-chain/partner-body-recon-0f460d098.json", "--out", str(pre)],
               cwd=prove.lv.ROOT, check=True)
subprocess.run(["node", "tools/openclinxr/asset-pipeline/anny/optimize_glb_meshopt.mjs", "--input", str(pre),
                "--output", str(out), "--report", str(D / "chainrecon-report.json"), "--simplify-ratio", "0.4",
                "--simplify-error", "0.001", "--simplify-only"], cwd=prove.lv.ROOT, check=True,
               env={**os.environ, "MISE_EXEC_AUTO_INSTALL": "false"}, stdout=subprocess.DEVNULL)
a, b = prove.lv.body_hashes(out.read_bytes()), prove.lv.body_hashes(prove.glbio.git_glb(split.TARGET))
print("body accessors", len(b), "differ", sum(a.get(k) != b.get(k) for k in set(a) | set(b)),
      "ctl bytes == prove.py ctl", out.read_bytes() == (D / "partner-recon-ctl.glb").read_bytes())
