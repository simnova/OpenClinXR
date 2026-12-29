"""Item 18z59: count accessor bufferViews off 4-byte alignment in each Vitruvian-carrying GLB at a list of revisions.
Usage: align.py [rev ...]  (default: HEAD and the commits that touched each GLB, newest 6). A path arg (*.glb) is read
from disk."""
import json
import struct
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[7]
GH = "apps/ui-xr/public/generated-humanoids"
CAST = ["mpfb-peds-nurse-kevin", "mpfb-ob-patient-aisha", "mpfb-family-partner-adult", "mpfb-clinical-physician-adult"]


def git(*a):
    return subprocess.run(["git", "-C", str(ROOT), *a], capture_output=True, check=True).stdout


def count(b):
    jl = struct.unpack("<I", b[12:16])[0]
    d = json.loads(b[20:20 + jl])
    views = {a["bufferView"] for a in d.get("accessors", []) if "bufferView" in a}
    bad = [j for j in views if d["bufferViews"][j].get("byteOffset", 0) % 4]
    return len(bad), len(views)


if __name__ == "__main__":
    for arg in sys.argv[1:]:
        if arg.endswith(".glb"):
            print(arg, "misaligned %d of %d" % count(Path(arg).read_bytes()))
    if any(a.endswith(".glb") for a in sys.argv[1:]):
        sys.exit()
    for actor in CAST:
        rel = f"{GH}/{actor}.glb"
        revs = sys.argv[1:] or git("log", "-n", "6", "--format=%h", "--", rel).decode().split()
        for rev in revs:
            subj = git("log", "-1", "--format=%s", rev).decode().strip()[:70]
            try:
                print(actor, rev, "misaligned %d of %d" % count(git("show", f"{rev}:{rel}")), "|", subj)
            except subprocess.CalledProcessError:
                print(actor, rev, "absent")
