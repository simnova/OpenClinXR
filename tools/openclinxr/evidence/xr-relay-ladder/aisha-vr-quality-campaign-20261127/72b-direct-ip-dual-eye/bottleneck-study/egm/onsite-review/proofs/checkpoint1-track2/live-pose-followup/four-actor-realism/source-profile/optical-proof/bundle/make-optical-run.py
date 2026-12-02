#!/usr/bin/env python3
"""make-optical-run.py -- portable optical baseline stager (CPU-only, no device).

Regenerates the two measured optical run files from verified STOCK using the
small unified patches in this dir, checks byte equality to the measured copy,
and stages a private runtime dir. Reuses the stock launch; never runs hardware.

  python3 make-optical-run.py --preflight   # temp-only CPU checks, no writes here
  python3 make-optical-run.py --stage DIR   # write the 2 files into private DIR

Readback protocol + verification are preserved, not copied: the staged CDP
does opticalArm once AFTER the normal timing window/collect
(__q72opticalArm -> poll __q72optical(0) -> read __q72optical(1) ->
__q72livePose), scored by run/verify-optical-run.py. Lab opt-in only:
without Q72_WARD_OPTICAL=1 the runner URL is stock byte-identical.
"""
import hashlib
import json
import py_compile
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

BUNDLE = Path(__file__).resolve().parent
OPTDIR = BUNDLE.parent
RUN = OPTDIR / "run"
STOCK_DEFAULT = BUNDLE / ".." / ".." / ".." / ".." / "ward-live" / "integrated"

# sha256 pins (measured 2026-12-01; stock files are read-only sources).
PINS = {
    "stock/run-ward-ladder.py": "e2997ab6aba3fe0654590105b90c2dba7de7e1703882500565572806d981f240",
    "stock/ward-60612-cdp.mjs": "e9c983e57798761170626c25fea3ef8f590a8161c90d68363a41d13205abaf32",
    "run/run-optical-ladder.py": "db949c0ccfd25a2170090c72855ddc0c837e787037b93913f8cebef58fd96613",
    "run/ward-60612-cdp-optical.mjs": "74713a6e4e546d4dbf2f8745ee5af67c798a26d368eb6f7d7a70a6952c1709f9",
}
JOBS = (
    ("run-ward-ladder.py", "run-optical-ladder.py", "optical-runner.patch",
     "run/run-optical-ladder.py"),
    ("ward-60612-cdp.mjs", "ward-60612-cdp-optical.mjs", "optical-cdp.patch",
     "run/ward-60612-cdp-optical.mjs"),
)


def sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def build(stock_dir, out_dir):
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    report = []
    for src_name, dst_name, patch_name, pin_key in JOBS:
        src = Path(stock_dir) / src_name
        if sha(src) != PINS["stock/" + src_name]:
            raise SystemExit(f"stock drift: {src} sha mismatch (refusing)")
        dst = out_dir / dst_name
        shutil.copyfile(src, dst)
        r = subprocess.run(["patch", "--batch", "-s", str(dst)],
                           stdin=(BUNDLE / patch_name).open("rb"),
                           capture_output=True, text=True, timeout=60)
        if r.returncode != 0:
            raise SystemExit(f"patch failed {patch_name}: {r.stderr.strip()}")
        got = sha(dst)
        if got != PINS[pin_key]:
            raise SystemExit(f"byte equality failed {dst_name}: {got}")
        report.append(f"{dst_name} sha256={got} BYTE-EQUAL")
    py_compile.compile(str(out_dir / "run-optical-ladder.py"), doraise=True)
    report.append("py_compile run-optical-ladder.py OK (compile only, not executed)")
    r = subprocess.run(["node", "--check", str(out_dir / "ward-60612-cdp-optical.mjs")],
                       capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise SystemExit(f"node --check failed: {r.stderr.strip()}")
    report.append("node --check ward-60612-cdp-optical.mjs OK")
    return report


def main(argv):
    stock = Path(argv[argv.index("--stock") + 1]).resolve() if "--stock" in argv \
        else STOCK_DEFAULT.resolve()
    if "--stage" in argv:
        dest = Path(argv[argv.index("--stage") + 1]).resolve()
        lines = build(stock, dest)
        print(f"staged private runtime dir: {dest} (stock launch reused, nothing executed)")
        print("\n".join(lines))
        return
    # Default: --preflight in per-job temp, plus scope digest from measured packet.
    with tempfile.TemporaryDirectory(prefix="optical-baseline-") as tmp:
        lines = build(stock, Path(tmp))
    pkt = json.loads((RUN / "optical-packet.json").read_text())
    lines.append(f"scope poseSeq={pkt['poseSeq']} epoch={pkt['epoch']} "
                 f"xrFrame={pkt['xrFrame']} capDigest={pkt['capDigest']}")
    lines.append(f"packet {pkt['source']} route={pkt['route']} "
                 f"coded={pkt['codedW_L']}x{pkt['codedH_L']}/eye bitmapDimsMatch={pkt['bitmapDimsMatch']}")
    lines.append(f"png sha256={pkt['pngSha256']} bytes={pkt['pngBytes']} "
                 f"{pkt['pngW']}x{pkt['pngH']} (full PNG stays at run/optical.png, not in git)")
    print("\n".join(lines))


if __name__ == "__main__":
    main(sys.argv)
