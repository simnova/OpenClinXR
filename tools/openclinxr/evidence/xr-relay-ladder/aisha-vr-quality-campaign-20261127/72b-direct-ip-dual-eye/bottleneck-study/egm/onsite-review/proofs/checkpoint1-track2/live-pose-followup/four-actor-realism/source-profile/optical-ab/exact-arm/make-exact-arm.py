#!/usr/bin/env python3
"""make-exact-arm.py -- offline builder/stager for the exact-arm adapter.

Verifies the two small pure-addition patches against read-only stock, stages
a private runtime dir (stock launch reused, nothing executed on hardware),
and proves the protocol with the bounded node harness. CPU-only, no device,
no browser, no network, no git writes outside the private stage dir.

  python3 make-exact-arm.py --preflight   # temp-only CPU checks
  python3 make-exact-arm.py --stage DIR   # write staged private runtime files

Pins: stock ward-encoded-driver.js sha + optical-proof.patch sha (read-only
sources). The staged driver must remain byte-identical to stock except for
the exact-arm hunks; node --check must pass on the staged file.
"""
import hashlib
import json
import py_compile
import re
import shutil
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
OPTICAL_AB = HERE.parent                  # optical-ab/
SOURCE_PROFILE = HERE.parents[1]          # source-profile/
LIVE_POSE_FOLLOWUP = HERE.parents[3]      # live-pose-followup/
STOCK_DRIVER = LIVE_POSE_FOLLOWUP / "ward-encoded" / "live" / "ward-encoded-driver.js"
OPTICAL_PATCH = SOURCE_PROFILE / "optical-proof" / "optical-proof.patch"
SAMPLE_PACKET = SOURCE_PROFILE / "optical-proof" / "sample-optical-packet.json"
SRC_PATCH = HERE / "exact-arm-source.patch"
VIEWER_PATCH = HERE / "exact-arm-viewer.patch"
HARNESS = HERE / "verify-exact-arm.mjs"

PINS = {
    "stock-driver": "1d50c1146ac802cfe105838e7baf66329a5588480de3e8c2ce650cdaaa28e72b",
    "optical-proof.patch": "0d90eaff6608fa3fea83f2f02287f3659d11dcf2d07a9ae7b1914ca3a44e0047",
}
EXPECT_DIGEST = "84215ac5"  # FNV-1a over sample-optical mats, both impls agree


def sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def parse_patch(text):
    """Split unified diff into (file, hunks) preserving order.

    Returns list of (cur_file, head, old_lines, new_lines) where old/new are
    content lines without the leading ' '/'+" marker. Raises on deletions,
    bad hunk counts, or malformed headers.
    """
    hunks = []
    cur_file = None
    lines = text.splitlines()
    i = 0
    while i < len(lines):
        ln = lines[i]
        if ln.startswith("--- a/"):
            cur_file = ln[6:].strip()
            i += 1
            continue
        if ln.startswith("+++ "):
            i += 1
            continue
        m = re.match(r"^@@ -(\d+),?(\d*) \+(\d+),?(\d*) @@", ln)
        if m:
            oc = int(m.group(2)) if m.group(2) != "" else 1
            nc = int(m.group(4)) if m.group(4) != "" else 1
            body = []
            j = i + 1
            while j < len(lines) and not lines[j].startswith("@@") and not lines[j].startswith("--- a/"):
                if lines[j].startswith("+++ "):
                    break
                body.append(lines[j])
                j += 1
            for b in body:
                if b.startswith("-") and not b.startswith("--- "):
                    raise SystemExit(f"patch not pure-addition ({b[:80]})")
                if b and b[0] not in (" ", "+"):
                    raise SystemExit(f"bad body line {b[:80]}")
            old = [b[1:] for b in body if b.startswith(" ")]
            new = [b[1:] for b in body if b.startswith(" ") or b.startswith("+")]
            if len(old) != oc:
                raise SystemExit(f"hunk old count {ln}: want {oc} got {len(old)}")
            if len(new) != nc:
                raise SystemExit(f"hunk new count {ln}: want {nc} got {len(new)}")
            if not old:
                raise SystemExit(f"empty old block {ln}")
            hunks.append((cur_file, ln, old, new))
            i = j
            continue
        if ln.strip() == "":
            i += 1
            continue
        raise SystemExit(f"unexpected patch line: {ln[:80]}")
    return hunks


def apply_pure_addition(target_path, hunks):
    """Splice pure-addition hunks into a copy of target_path by exact anchor."""
    lines = Path(target_path).read_text().splitlines()
    for (f, head, old, new) in hunks:
        n = len(old)
        idxs = [k for k in range(len(lines) - n + 1) if lines[k:k + n] == old]
        if len(idxs) != 1:
            raise SystemExit(f"anchor not unique/single {f} {head} found={len(idxs)}")
        k = idxs[0]
        lines[k:k + n] = new
    Path(target_path).write_text("\n".join(lines) + "\n")


def digest64(mats):
    try:
        if not mats or len(mats) != 4:
            return None
        h = 0x811C9DC5
        for a in mats:
            if not a or len(a) != 16:
                return None
            for v in a:
                if not isinstance(v, (int, float)) or v != v or v in (float("inf"), float("-inf")):
                    return None
                u = struct.unpack("<I", struct.pack("<f", float(v)))[0]
                for sh in (0, 8, 16, 24):
                    h ^= (u >> sh) & 0xFF
                    h = (h * 0x01000193) & 0xFFFFFFFF
        return format(h, "08x")
    except Exception:
        return None


def check_source_patch():
    text = SRC_PATCH.read_text()
    if not text.startswith("--- a/ward-encoded-driver.js"):
        raise SystemExit("source patch header must be --- a/ward-encoded-driver.js")
    hunks = parse_patch(text)
    if len(hunks) != 3:
        raise SystemExit(f"source patch want 3 hunks got {len(hunks)}")
    for tok in ["EXACT_ARM_CAP", "exactArmDigest64", "__wardExactArm", "__wardExactArmPush",
                "__wardExactArmInstall", "__wardExactArmRead", "__wardExactArmStatus",
                "targetSeq", "targetEpoch", "clone()", "createImageBitmap",
                "OffscreenCanvas", "SOURCE_ATLAS", "capDigest", "fail closed"]:
        if tok not in text:
            raise SystemExit(f"source patch missing token {tok}")
    for bad in ["readPixels", "toDataURL", "captureScreenshot", "archived"]:
        if bad in text:
            raise SystemExit(f"source patch forbidden token {bad}")
    stock = STOCK_DRIVER.read_text().splitlines()
    pool = set(stock)
    for (f, head, old, new) in hunks:
        for ln in old:
            if ln not in pool:
                raise SystemExit(f"source anchor ungrounded in stock: {ln[:100]}")
        # contiguity of the old run in stock
        n = len(old)
        if not any(stock[k:k + n] == old for k in range(len(stock) - n + 1)):
            raise SystemExit(f"source anchor not contiguous: {head}")
    return hunks


def check_viewer_patch():
    text = VIEWER_PATCH.read_text()
    if "--- a/q72-viewer.mjs" not in text or "--- a/index.html" not in text:
        raise SystemExit("viewer patch must touch q72-viewer.mjs + index.html")
    hunks = parse_patch(text)
    if len(hunks) != 4:
        raise SystemExit(f"viewer patch want 4 hunks got {len(hunks)}")
    for tok in ["opticalTarget", "opticalAnnounceTarget", "__q72opticalArmTarget",
                "targetSeq", "targetEpoch", "window-passed", "epoch-changed",
                "fail closed", "reuse legacy verified clone/convert path unchanged"]:
        if tok not in text:
            raise SystemExit(f"viewer patch missing token {tok}")
    for bad in ["readPixels", "toDataURL", "captureScreenshot"]:
        if bad in text:
            raise SystemExit(f"viewer patch forbidden token {bad}")
    # Anchors ground in optical-proof.patch ADDED lines (offline: no viewer stock).
    added = [l[1:] for l in OPTICAL_PATCH.read_text().splitlines() if l.startswith("+") and not l.startswith("+++ ")]
    pool = set(added)
    for (f, head, old, new) in hunks:
        for ln in old:
            if ln not in pool:
                raise SystemExit(f"viewer anchor ungrounded in optical-proof.patch: {ln[:100]}")
    return hunks


def build(stock_dir, out_dir):
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    report = []
    if sha(STOCK_DRIVER) != PINS["stock-driver"]:
        raise SystemExit("stock drift: ward-encoded-driver.js sha mismatch (refusing)")
    if sha(OPTICAL_PATCH) != PINS["optical-proof.patch"]:
        raise SystemExit("stock drift: optical-proof.patch sha mismatch (refusing)")
    report.append("pins ok (stock driver + optical-proof.patch)")
    src_hunks = check_source_patch()
    report.append(f"source patch ok (3 hunks, pure-addition, anchors grounded in stock)")
    check_viewer_patch()
    report.append("viewer patch ok (4 hunks, pure-addition, anchors grounded in optical-proof.patch)")
    staged = out_dir / "ward-encoded-driver.exact-arm.js"
    shutil.copyfile(STOCK_DRIVER, staged)
    apply_pure_addition(staged, src_hunks)
    report.append("staged ward-encoded-driver.exact-arm.js (private copy, stock untouched)")
    r = subprocess.run(["node", "--check", str(staged)], capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise SystemExit(f"node --check staged driver failed: {r.stderr.strip()}")
    report.append("node --check staged driver OK")
    smoke_staged(staged)
    report.append("staged-driver smoke ok (hooks live, inert default, off-target no-clone, epoch fail-closed, exact hit 84215ac5, error-path close-once)")
    r = subprocess.run(["node", "--check", str(HARNESS)], capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise SystemExit(f"node --check harness failed: {r.stderr.strip()}")
    report.append("node --check verify-exact-arm.mjs OK")
    py_compile.compile(str(HERE / "make-exact-arm.py"), doraise=True)
    report.append("py_compile make-exact-arm.py OK (compile only)")
    # Shared digest law cross-check on real sample matrices.
    pkt = json.loads(SAMPLE_PACKET.read_text())
    dg = digest64([pkt["capC2W_L"], pkt["capProj_L"], pkt["capC2W_R"], pkt["capProj_R"]])
    if dg != EXPECT_DIGEST:
        raise SystemExit(f"digest cross-check failed: got {dg} want {EXPECT_DIGEST}")
    report.append(f"digest cross-check ok ({dg} == Quest/node law on sample-optical mats)")
    # Stage sample rendezvous + expected-output skeleton (synthetic, labeled).
    fresh = {"seq": 3231, "epoch": 1}
    rend = {"protocol": "exact-arm/v1", "targetSeq": fresh["seq"] + 180,
            "targetEpoch": fresh["epoch"], "window": 0, "attempt": 1,
            "maxAttempts": 3, "scheduledFromSeq": fresh["seq"],
            "scheduledFromEpoch": fresh["epoch"], "minAdvance": 180,
            "createdMs": 0, "note": "synthetic sample: coordinator rewrites after dwell CDP read"}
    (out_dir / "exact-arm-target.sample.json").write_text(json.dumps(rend, indent=1) + "\n")
    report.append(f"staged exact-arm-target.sample.json (target={rend['targetSeq']}/e{rend['targetEpoch']} window=0)")
    return report


def smoke_staged(staged):
    """Execute the ACTUAL staged driver hooks in node with browser stubs.

    Proves the patched artifact (not just the harness model) arms, gates,
    clones, digests, and cleans up. createImageBitmap is left undefined so
    the read path takes its error branch and must still close clones once.
    """
    pkt = json.loads(SAMPLE_PACKET.read_text())
    mats = [pkt["capC2W_L"], pkt["capProj_L"], pkt["capC2W_R"], pkt["capProj_R"]]
    smoke = r"""
import fs from 'node:fs';
const [staged, matPath] = process.argv.slice(2);
globalThis.window = {};
globalThis.performance = { now: () => 1000 };
eval(fs.readFileSync(staged, 'utf8'));
const mats = JSON.parse(fs.readFileSync(matPath, 'utf8'));
const assert = (c, m) => { if (!c) { console.log('FAIL staged-smoke ' + m); process.exit(1); } console.log('PASS staged-smoke ' + m); };
assert(typeof window.__wardExactArmInstall === 'function', 'install hook live');
assert(typeof window.__wardExactArmPush === 'function', 'push hook live');
assert(typeof window.__wardExactArmRead === 'function', 'read hook live');
assert(typeof window.__wardExactArmStatus === 'function', 'status hook live');
let st = window.__wardExactArmStatus();
assert(st.armed === false && st.ring === 0 && st.cap === 2, 'inert default disarmed empty ring cap=2');
assert(window.__wardExactArmInstall({targetSeq: 0, targetEpoch: 1}).armed === false, 'bad target refused');
assert(window.__wardExactArmInstall({targetSeq: 5000, targetEpoch: 2, window: 0, attempt: 1}).armed === true, 'armed 5000/2');
const mk = () => ({ cloned: false, closed: false, closes: 0,
  clone() { const c = mk(); c.cloned = true; return c; },
  close() { this.closed = true; this.closes++; } });
const f32 = (a) => new Float32Array(a);
const cap = (seq, epoch) => ({ seq, epoch, prevL: 0, prevR: 0, isKey: true,
  lcw: f32(mats[0]), lp: f32(mats[1]), rcw: f32(mats[2]), rp: f32(mats[3]) });
let aL = mk(), aR = mk();
let r = window.__wardExactArmPush(aL, aR, cap(4999, 2));
assert(r.kept === false && !aL.cloned && !aR.cloned && window.__wardExactArm.armed === true, 'off-target ignored without clone, arm retained');
r = window.__wardExactArmPush(mk(), mk(), cap(5000, 3));
assert(r.kept === false && r.reason === 'epoch-changed' && window.__wardExactArm.armed === false, 'epoch mismatch fail-closed + disarmed');
assert(window.__wardExactArmInstall({targetSeq: 5000, targetEpoch: 2, window: 0, attempt: 1}).armed === true, 're-armed');
r = window.__wardExactArmPush(mk(), mk(), cap(5000, 2));
assert(r.kept === true && r.capDigest === '""" + EXPECT_DIGEST + """', 'exact hit kept digest=' + r.capDigest);
st = window.__wardExactArmStatus();
assert(st.armed === false && st.ring === 1, 'one-shot consumed ring=1');
const rd = await window.__wardExactArmRead(0);
assert(rd.hasResult === false && typeof rd.error === 'string', 'read error branch without bitmap API');
st = window.__wardExactArmStatus();
assert(st.ring === 0, 'error path drained ring (close-once)');
console.log('STAGED_SMOKE_OK');
"""
    with tempfile.TemporaryDirectory(prefix="exact-arm-smoke-") as tmp:
        matf = Path(tmp) / "mats.json"
        matf.write_text(json.dumps(mats))
        smokef = Path(tmp) / "smoke.mjs"
        smokef.write_text(smoke)
        r = subprocess.run(["node", str(smokef), str(staged), str(matf)],
                           capture_output=True, text=True, timeout=60)
    print("--- staged smoke ---")
    print((r.stdout or "").strip())
    if r.returncode != 0:
        raise SystemExit(f"staged smoke FAILED: {(r.stderr or '').strip()[:500]}")


def main(argv):
    if "--stage" in argv:
        dest = Path(argv[argv.index("--stage") + 1]).resolve()
        lines = build(STOCK_DRIVER.parent, dest)
        print(f"staged private runtime dir: {dest} (stock launch reused, nothing executed)")
        print("\n".join(lines))
        return
    with tempfile.TemporaryDirectory(prefix="exact-arm-") as tmp:
        lines = build(STOCK_DRIVER.parent, Path(tmp))
    r = subprocess.run(["node", str(HARNESS)], capture_output=True, text=True, timeout=60)
    print("\n".join(lines))
    print("--- harness ---")
    print((r.stdout or "").strip())
    if r.stderr.strip():
        print("harness stderr: " + r.stderr.strip()[:500])
    if r.returncode != 0:
        raise SystemExit("verify-exact-arm.mjs FAILED")
    print("EXACT_ARM_CPU_PREFLIGHT_OK")


if __name__ == "__main__":
    main(sys.argv)
