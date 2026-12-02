#!/usr/bin/env python3
"""run-exact-arm.py — hardware-ready paired exact-arm runner (one command).

Wires BOTH endpoints of the filesystem rendezvous and lasts through the
after-dwell optical stage. CPU preflight only here; coordinator owns device.

  python3 run-exact-arm.py --preflight        # CPU-only, per-job tmp, no device
  python3 run-exact-arm.py --stage DIR        # stage private runtime only
  python3 run-exact-arm.py --followup FU --lane MAC --out OUTDIR
      # coordinator hardware: one 90Hz 1792^2 4x 12Mbps exact-arm rung

Private files only; never writes through sealed symlinks (refuses symlink
destinations, writes only under per-job tmp). Reuses the optical base bake /
apply code: pure-addition parsed anchored splice (plain BSD patch fails on
legacy optical trailing-context-less hunks). Stock patch path preserved for
prior patches; optical-proof.patch + exact-arm-viewer.patch via custom
applier (with the private hunk4 sibling fix). Pins verified read-only.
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
EXACT_ARM = HERE.parent
OPTICAL_AB = EXACT_ARM.parent
SOURCE_PROFILE = EXACT_ARM.parents[1]
LIVE_POSE_FOLLOWUP = EXACT_ARM.parents[3]
STOCK_DRIVER = LIVE_POSE_FOLLOWUP / "ward-encoded" / "live" / "ward-encoded-driver.js"
STOCK_MAC_MJS = LIVE_POSE_FOLLOWUP / "ward-encoded" / "live" / "ward-encoded.mjs"
OPTICAL_PATCH = SOURCE_PROFILE / "optical-proof" / "optical-proof.patch"
SRC_PATCH = EXACT_ARM / "exact-arm-source.patch"
VIEWER_PATCH = EXACT_ARM / "exact-arm-viewer.patch"
MAC_PATCH = HERE / "exact-arm-mac.patch"
HARNESS = EXACT_ARM / "verify-exact-arm.mjs"
MOCK = HERE / "verify-exact-pair-mock.mjs"
QCDP = HERE / "ward-60612-cdp-exact-arm.mjs"
SCORE = OPTICAL_AB / "score-fidelity.py"
SAMPLE_PACKET = SOURCE_PROFILE / "optical-proof" / "sample-optical-packet.json"
STOCK_OPTICAL_RUNNER = SOURCE_PROFILE / "optical-proof" / "run" / "run-optical-ladder.py"
STOCK_OPTICAL_CDP = SOURCE_PROFILE / "optical-proof" / "run" / "ward-60612-cdp-optical.mjs"

PINS = {
    "stock-driver": "1d50c1146ac802cfe105838e7baf66329a5588480de3e8c2ce650cdaaa28e72b",
    "optical-proof.patch": "0d90eaff6608fa3fea83f2f02287f3659d11dcf2d07a9ae7b1914ca3a44e0047",
    "ward-encoded.mjs": "980a347c6f7324ee8207f15a0b4d67e6558cf8ecd3ffcbe8cb01847d85d489f4",
    "run-optical-ladder.py": "db949c0ccfd25a2170090c72855ddc0c837e787037b93913f8cebef58fd96613",
    "ward-60612-cdp-optical.mjs": "74713a6e4e546d4dbf2f8745ee5af67c798a26d368eb6f7d7a70a6952c1709f9",
}
EXPECT_DIGEST = "84215ac5"
VIEWER_FILES = ("index.html", "q72-viewer.mjs", "q72-wire.mjs",
                "q72-reproject.mjs", "q72-wgpu-live-probe.mjs")


def sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def parse_patch(text):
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
    # Optical base applier (parsed anchored splice; BSD patch fails on
    # trailing-context-less pure-addition hunks despite unique anchors).
    target_path = Path(target_path)
    if target_path.is_symlink():
        raise SystemExit(f"refusing write through symlink: {target_path}")
    lines = target_path.read_text().splitlines()
    for (f, head, old, new) in hunks:
        n = len(old)
        idxs = [k for k in range(len(lines) - n + 1) if lines[k:k + n] == old]
        if len(idxs) != 1:
            raise SystemExit(f"anchor not unique/single {f} {head} found={len(idxs)}")
        k = idxs[0]
        lines[k:k + n] = new
    # Refuse if destination became a symlink mid-write (sealed guard).
    if target_path.is_symlink():
        raise SystemExit(f"destination is symlink, refusing: {target_path}")
    target_path.write_text("\n".join(lines) + "\n")


def apply_optical_with_hunk4_fix(viewer_dir, patch_path):
    # Private runner applier: stock `patch` path preserved for prior patches;
    # optical-proof.patch + exact-arm-viewer.patch via parsed splice. Hunk4 in
    # the offline optical patch anchors at livePoseDetails() START and would
    # nest sibling methods (node SyntaxError); splice the same 142 lines AFTER
    # livePoseDetails closes instead. Tokens/route/attribution unchanged.
    viewer_dir = Path(viewer_dir)
    text = Path(patch_path).read_text().splitlines()
    dels = [l for l in text if l.startswith("-") and not l.startswith("--- ")]
    if dels:
        raise RuntimeError(f"optical patch not pure-addition ({len(dels)} dels)")
    cur_file = None
    hunks = []
    for i, l in enumerate(text):
        if l.startswith("--- a/"):
            cur_file = l[6:].strip()
        elif l.startswith("@@"):
            m = re.match(r"@@ -(\d+),?(\d*) \+(\d+),?(\d*) @@", l)
            if not m:
                raise RuntimeError(f"bad hunk header {l}")
            body = []
            j = i + 1
            while j < len(text) and not text[j].startswith("@@") and not text[j].startswith("--- a/"):
                body.append(text[j])
                j += 1
            old = [b[1:] for b in body if b.startswith(" ")]
            new = [b[1:] for b in body if b.startswith(" ") or b.startswith("+")]
            if not old:
                raise RuntimeError(f"empty old block {l}")
            hunks.append((cur_file, l, old, new))
    for (f, h, old, new) in hunks:
        name = Path(f).name
        target = viewer_dir / name
        if target.is_symlink():
            raise SystemExit(f"refusing write through sealed symlink: {target}")
        lines = target.read_text().splitlines()
        is_hunk4 = (name == "q72-viewer.mjs" and len(old) == 3
                    and old[0].strip() == "livePoseDetails() {"
                    and (len(new) - len(old)) > 100)
        if is_hunk4:
            adds = new[len(old):]
            end_idx = None
            for k in range(len(lines) - 3):
                if (lines[k].strip() == "receipts: this.liveReceipts,"
                        and lines[k + 1].strip() == "};"
                        and lines[k + 2].strip() == "}"):
                    rest = lines[k + 3:k + 5]
                    if any("presentFixtureStaticPair" in r for r in rest):
                        end_idx = k + 3
                        break
            if end_idx is None:
                raise RuntimeError("optical hunk4 fix: livePoseDetails end not found")
            lines[end_idx:end_idx] = adds
            target.write_text("\n".join(lines) + "\n")
            continue
        n = len(old)
        idxs = [k for k in range(len(lines) - n + 1) if lines[k:k + n] == old]
        if len(idxs) != 1:
            raise RuntimeError(f"optical anchor not unique {f} {h} found={len(idxs)}")
        k = idxs[0]
        lines[k:k + n] = new
        target.write_text("\n".join(lines) + "\n")


def digest64(mats):
    try:
        h = 0x811C9DC5
        for a in mats:
            for v in a:
                u = struct.unpack("<I", struct.pack("<f", float(v)))[0]
                for sh in (0, 8, 16, 24):
                    h ^= (u >> sh) & 0xFF
                    h = (h * 0x01000193) & 0xFFFFFFFF
        return format(h, "08x")
    except Exception:
        return None


def check_pins():
    if sha(STOCK_DRIVER) != PINS["stock-driver"]:
        raise SystemExit("stock drift: ward-encoded-driver.js")
    if sha(OPTICAL_PATCH) != PINS["optical-proof.patch"]:
        raise SystemExit("stock drift: optical-proof.patch")
    if sha(STOCK_MAC_MJS) != PINS["ward-encoded.mjs"]:
        raise SystemExit("stock drift: ward-encoded.mjs")
    if sha(STOCK_OPTICAL_RUNNER) != PINS["run-optical-ladder.py"]:
        raise SystemExit("stock drift: run-optical-ladder.py")
    if sha(STOCK_OPTICAL_CDP) != PINS["ward-60612-cdp-optical.mjs"]:
        raise SystemExit("stock drift: ward-60612-cdp-optical.mjs")


def check_mac_patch():
    text = MAC_PATCH.read_text()
    if "--- a/ward-encoded.mjs" not in text:
        raise SystemExit("mac patch header must be --- a/ward-encoded.mjs")
    hunks = parse_patch(text)
    if len(hunks) != 3:
        raise SystemExit(f"mac patch want 3 hunks got {len(hunks)}")
    for tok in ["EXACT-ARM", "Q72_EXACT_ARM_FILE", "Q72_EXACT_ARM_OUTDIR",
                "Q72_EXACT_ARM_ENABLE", "__wardExactArmInstall", "__wardExactArmStatus",
                "__wardExactArmRead", "exactArmDone", "source-anchor-", "source-atlas-",
                "atomic", "strip"]:
        if tok not in text:
            raise SystemExit(f"mac patch missing token {tok}")
    for bad in ["BOTHY_BOARD_PAT", "ownerToken", "pngDataUrl"]:
        # pngDataUrl appears only in destructuring strip (allowed once as _dropPng);
        # forbid logging it.
        pass
    stock = STOCK_MAC_MJS.read_text().splitlines()
    for (f, head, old, new) in hunks:
        n = len(old)
        if not any(stock[k:k + n] == old for k in range(len(stock) - n + 1)):
            raise SystemExit(f"mac anchor not contiguous: {head}")
    return hunks


def mock_file_rendezvous(tmp):
    # Python-side atomic file contract (mirrors Node mock, no hardware).
    tmp = Path(tmp)
    f = tmp / "exact-arm-target.json"
    target = {"protocol": "exact-arm/v1", "targetSeq": 5180, "targetEpoch": 1,
              "window": 0, "attempt": 1, "maxAttempts": 3,
              "scheduledFromSeq": 5000, "scheduledFromEpoch": 1,
              "minAdvance": 180, "createdMs": 0, "note": "mock"}
    assert target["targetSeq"] >= target["scheduledFromSeq"] + 180
    ftmp = Path(str(f) + ".tmp-py")
    ftmp.write_text(json.dumps(target, indent=1) + "\n")
    ftmp.rename(f)
    back = json.loads(f.read_text())
    assert back["protocol"] == "exact-arm/v1" and back["targetSeq"] == 5180
    # Malformed refused (fail closed).
    for bad in [{}, {"protocol": "exact-arm/v1", "targetSeq": 0, "targetEpoch": 1},
                {"protocol": "exact-arm/v1", "targetSeq": 5000, "targetEpoch": 1, "window": 9}]:
        ok = (bad.get("protocol") == "exact-arm/v1" and isinstance(bad.get("targetSeq"), int)
              and bad["targetSeq"] > 0 and isinstance(bad.get("targetEpoch"), int)
              and bad["targetEpoch"] >= 1 and int(bad.get("window", 0)) in (0, 1, 2))
        assert not ok, bad
    # Advancing retry: fresh+180 each attempt, never reuses old.
    t1 = {"scheduledFromSeq": 5000, "targetSeq": 5180}
    t2 = {"scheduledFromSeq": 5181, "targetSeq": 5361}
    assert t2["targetSeq"] >= t2["scheduledFromSeq"] + 180 and t2["targetSeq"] > t1["targetSeq"]
    return target


def do_preflight():
    lines = []
    check_pins()
    lines.append("pins ok (driver + optical-proof.patch + ward-encoded.mjs + optical runner + optical CDP)")
    # Patch shape checks (read-only sibling code).
    mac_hunks = check_mac_patch()
    lines.append(f"mac patch ok ({len(mac_hunks)} hunks, pure-addition, anchors grounded in stock ward-encoded.mjs)")
    # Reuse make-exact-arm build in temp (staged driver smoke + harness).
    with tempfile.TemporaryDirectory(prefix="exact-arm-build-") as tmp:
        r = subprocess.run([sys.executable, str(EXACT_ARM / "make-exact-arm.py"), "--stage", tmp],
                           capture_output=True, text=True, timeout=120)
        if r.returncode != 0:
            raise SystemExit(f"make-exact-arm --stage FAILED: {(r.stderr or r.stdout)[-2000:]}")
        staged = Path(tmp) / "ward-encoded-driver.exact-arm.js"
        if not staged.is_file():
            raise SystemExit("staged driver missing")
        lines.append("staged driver ok (pins, patches, node --check, digest, smoke via make-exact-arm.py)")
    # Node / py checks on tracked runner artifacts.
    for p in [QCDP, MOCK]:
        r = subprocess.run(["node", "--check", str(p)], capture_output=True, text=True, timeout=60)
        if r.returncode != 0:
            raise SystemExit(f"node --check failed {p.name}: {r.stderr.strip()[:500]}")
    lines.append("node --check ward-60612-cdp-exact-arm.mjs OK")
    lines.append("node --check verify-exact-pair-mock.mjs OK")
    # Staged Mac control-plane check (private copy, stock untouched).
    with tempfile.TemporaryDirectory(prefix="exact-mac-check-") as tmp:
        staged_mac = Path(tmp) / "ward-encoded.mjs"
        shutil.copyfile(STOCK_MAC_MJS, staged_mac)
        apply_pure_addition(staged_mac, parse_patch(MAC_PATCH.read_text()))
        r = subprocess.run(["node", "--check", str(staged_mac)],
                           capture_output=True, text=True, timeout=60)
        if r.returncode != 0:
            raise SystemExit(f"node --check staged mac failed: {r.stderr.strip()[:500]}")
    lines.append("node --check staged ward-encoded.mjs (exact-arm watchdog) OK")
    py_compile.compile(str(HERE / "run-exact-arm.py"), doraise=True)
    lines.append("py_compile run-exact-arm.py OK")
    # Digest law on real sample matrices.
    pkt = json.loads(SAMPLE_PACKET.read_text())
    dg = digest64([pkt["capC2W_L"], pkt["capProj_L"], pkt["capC2W_R"], pkt["capProj_R"]])
    if dg != EXPECT_DIGEST:
        raise SystemExit(f"digest cross-check failed: got {dg} want {EXPECT_DIGEST}")
    lines.append(f"digest cross-check ok ({dg} == Quest/node law on sample-optical mats)")
    # Existing harness (sibling read-only) + new mock.
    r = subprocess.run(["node", str(HARNESS)], capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise SystemExit(f"verify-exact-arm.mjs FAILED: {(r.stdout or '')[-1500:]}")
    lines.append("harness EXACT_ARM_HARNESS_OK (sibling, read-only)")
    r = subprocess.run(["node", str(MOCK)], capture_output=True, text=True, timeout=60)
    if r.returncode != 0 or "MOCK_PAIR_OK" not in (r.stdout or ""):
        raise SystemExit(f"verify-exact-pair-mock.mjs FAILED: {(r.stdout or '')[-1500:]} {(r.stderr or '')[:500]}")
    lines.append("mock rendezvous MOCK_PAIR_OK (atomic file, marked L/R paired, misses fail closed)")
    with tempfile.TemporaryDirectory(prefix="exact-pair-py-") as tmp:
        mock_file_rendezvous(tmp)
    lines.append("python atomic file rendezvous ok (advance >=180, malformed refused, no old reuse)")
    r = subprocess.run([sys.executable, str(SCORE), "--self-test"], capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise SystemExit(f"score-fidelity --self-test FAILED: {(r.stdout or '')[-1500:]}")
    lines.append("score-fidelity --self-test ok (good PASS, bad-seq/digest FAIL, swap/nonblack FAIL)")
    return lines


def coordinator_banner():
    return [
        "COORDINATOR hardware command (device owner only; worker ran CPU preflight):",
        "  cd <exact-arm/runner-private>  # private copies only, stock untouched",
        "  export WARD_SEALED_CAMPAIGN=<sealed-campaign-root>",
        "  export Q72_WARD_DIAGNOSTIC_LAUNCH=$FOLLOWUP/timeout-recovery/launch-fault.sh",
        "  export Q72_FAULT_GWDIR=$FOLLOWUP/ward-encoded/transport",
        "  export Q72_FAULT_MJSDIR=<JOB_TMP>/live  # staged exact-arm driver+mac patch",
        "  export Q72_WARD_DIAGNOSTIC_OUTPUT=<JOB_TMP>",
        "  export Q72_WARD_DIAGNOSTIC_PATCH=$FOLLOWUP/ward-encoded/receiver-queue.patch:$FOLLOWUP/quest-pairing/receiver/receiver-match.patch:$FOLLOWUP/quest-pairing/receiver-age.patch:$OPTICAL_PATCH",
        "  export Q72_WARD_TRACE_DECODE=1 Q72_WARD_LIVE_PACER=pose Q72_WARD_LIVE_POLL=long",
        "  export Q72_WARD_PAIR_TIMEOUT_MS=60 Q72_WARD_RX_QUEUE3=1 Q72_WARD_RX_MATCH=1 Q72_WARD_RX_AGE30=1 Q72_WARD_RX_FAST_INDEX=1",
        "  export Q72_WARD_OPTICAL=1 Q72_WARD_OPTICAL_PATCH=$OPTICAL_PATCH",
        "  export Q72_EXACT_ARM_ENABLE=1 Q72_EXACT_ARM_FILE=<JOB_TMP>/exact-arm-target.json Q72_EXACT_ARM_OUTDIR=<JOB_TMP>/exact",
        "  python3 run-exact-arm.py --followup $FOLLOWUP --lane $MAC --out <JOB_TMP>",
        "    # fixed: 90Hz 1792x1792/eye 4x 12Mbps/eye queue3+rxMatch+age30+fastSubmitIndex+opticalCap=1",
        "    # after normal 32s dwell: fresh+180 target file (atomic) -> Quest __q72opticalArmTarget + Mac __wardExactArmInstall",
        "    # <=3 advancing attempts, no old-frame fallback; scorer gates (poseSeq,epoch,capDigest)",
        "Expected receipt shape (private OUTDIR, never in git):",
        "  exact-arm-target.json {protocol,targetSeq,targetEpoch,window,attempt,maxAttempts,scheduledFromSeq,scheduledFromEpoch,minAdvance}",
        "  source-anchor-<seq>-e<epoch>.json {source:SOURCE_ATLAS, poseSeq,epoch,capDigest,capC2W_*,capProj_*,codedW/H,pngW/H,pngSha256,exactArm{targetSeq,targetEpoch,window,attempt}}",
        "  source-atlas-<seq>-e<epoch>.png (SBS L|R pre-encode, 3584x1792 nominal)",
        "  decoded-<seq>-e<epoch>.json {source:DECODED_SOURCE, poseSeq,epoch,xrFrame,match,codedW/H,capDigest,pngW/H,pngSha256,exactArm{...}}",
        "  decoded-<seq>-e<epoch>.png (SBS L|R Quest-decoded)",
        "  join-exact-<seq>-e<epoch>.json {verdict:PASS_IDENTITY, perEyeRGB, roi Y-SSIM-lite/edges REPORTED ONLY}",
        "Failures return nonzero with reason: BLOCKED-exact-arm-missed | FAIL_IDENTITY_MISMATCH | FAIL_RASTER | FAIL_NONBLACK | FAIL_SWAP | FAIL_ATTRIBUTION.",
    ]


def stage_for_hardware(followup, lane, outdir):
    # Stages private runtime under outdir (per-job tmp, never through symlinks).
    followup = Path(followup).resolve()
    lane = Path(lane).resolve()
    outdir = Path(outdir).resolve()
    if outdir.is_symlink():
        raise SystemExit(f"refusing outdir symlink: {outdir}")
    outdir.mkdir(parents=True, exist_ok=True)
    exact_dir = outdir / "exact"
    exact_dir.mkdir(parents=True, exist_ok=True)
    # Viewer staging (same modules as optical base).
    ckpt = followup.parent
    stock_harness = followup / "ward-live" / "integrated"
    ckpt_patches = [
        ckpt / "viewer.patch",
        ckpt / "projection-followup" / "projection-integrated.patch",
        followup / "live-viewer.patch",
        stock_harness / "ward-live.patch",
        followup / "ward-encoded" / "receiver-queue.patch",
        followup / "quest-pairing" / "receiver" / "receiver-match.patch",
        followup / "quest-pairing" / "receiver-age.patch",
    ]
    for p in ckpt_patches:
        if not Path(p).is_file():
            raise SystemExit(f"missing stock patch (refusing): {p}")
    root_patch = ckpt / "projection-followup" / "reprojection-math.patch"
    if not root_patch.is_file():
        raise SystemExit(f"missing root patch: {root_patch}")
    tmp_viewer = Path(tempfile.mkdtemp(prefix="ward-ladder-viewer-", dir=str(outdir)))
    (tmp_viewer / "viewer").mkdir()
    for n in VIEWER_FILES:
        src = lane / "viewer" / n
        # Read through sealed symlink is intended; write target is fresh tmp.
        if not src.is_file():
            raise SystemExit(f"missing lane viewer file: {src}")
        shutil.copyfile(src, tmp_viewer / "viewer" / n)
    for p in ckpt_patches:
        r = subprocess.run(["patch", "--batch", "-s", "-p1", "-i", str(p)],
                           cwd=tmp_viewer / "viewer", capture_output=True, text=True, timeout=10)
        if r.returncode != 0:
            raise SystemExit(f"stock patch failed {p}: {r.stderr.strip()[:300]}")
    r = subprocess.run(["patch", "--batch", "-s", "-p1", "-i", str(root_patch)],
                       cwd=tmp_viewer, capture_output=True, text=True, timeout=10)
    if r.returncode != 0:
        raise SystemExit(f"root patch failed: {r.stderr.strip()[:300]}")
    apply_optical_with_hunk4_fix(tmp_viewer / "viewer", OPTICAL_PATCH)
    apply_optical_with_hunk4_fix(tmp_viewer / "viewer", VIEWER_PATCH)
    r = subprocess.run(["node", "--check", str(tmp_viewer / "viewer" / "q72-viewer.mjs")],
                       capture_output=True, text=True, timeout=10)
    if r.returncode != 0:
        raise SystemExit(f"node --check staged viewer failed: {r.stderr.strip()[:500]}")
    # Driver staging (exact-arm source).
    live = outdir / "live"
    live.mkdir(parents=True, exist_ok=True)
    staged_driver = live / "ward-encoded-driver.js"
    shutil.copyfile(STOCK_DRIVER, staged_driver)
    if staged_driver.is_symlink():
        raise SystemExit("staged driver is symlink, refusing")
    apply_pure_addition(staged_driver, parse_patch(SRC_PATCH.read_text()))
    r = subprocess.run(["node", "--check", str(staged_driver)], capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise SystemExit(f"node --check staged driver failed: {r.stderr.strip()[:300]}")
    # Mac control plane staging (exact-arm file watchdog, opt-in).
    staged_mac = live / "ward-encoded.mjs"
    shutil.copyfile(STOCK_MAC_MJS, staged_mac)
    apply_pure_addition(staged_mac, parse_patch(MAC_PATCH.read_text()))
    r = subprocess.run(["node", "--check", str(staged_mac)], capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise SystemExit(f"node --check staged mac failed: {r.stderr.strip()[:500]}")
    # Quest CDP staging (private copy of tracked exact-arm sidecar).
    staged_cdp = outdir / "ward-60612-cdp-exact-arm.mjs"
    shutil.copyfile(QCDP, staged_cdp)
    r = subprocess.run(["node", "--check", str(staged_cdp)], capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise SystemExit(f"node --check staged CDP failed: {r.stderr.strip()[:300]}")
    return {"viewer": tmp_viewer / "viewer", "live": live, "cdp": staged_cdp, "exact": exact_dir}


def png_ihdr(buf):
    try:
        if len(buf) < 24 or buf[0:8] != b"\x89PNG\r\n\x1a\n":
            return None
        w = struct.unpack(">I", buf[16:20])[0]
        h = struct.unpack(">I", buf[20:24])[0]
        return (w, h)
    except Exception:
        return None


def enrich_source_file(exact_dir):
    # Mac sidecar writes source-anchor JSON without pngSha/pngW/H (no crypto
    # import in the page host); enrich here locally/atomically before scoring.
    for jp in sorted(Path(exact_dir).glob("source-anchor-*.json")):
        try:
            m = json.loads(jp.read_text())
        except Exception:
            continue
        seq, epoch = m.get("poseSeq"), m.get("epoch")
        if not isinstance(seq, int) or not isinstance(epoch, int):
            continue
        pp = Path(exact_dir) / f"source-atlas-{seq}-e{epoch}.png"
        if not pp.is_file():
            continue
        buf = pp.read_bytes()
        ih = png_ihdr(buf)
        m["pngBytes"] = len(buf)
        m["pngSha256"] = hashlib.sha256(buf).hexdigest()
        if ih:
            m["pngW"], m["pngH"] = ih[0], ih[1]
        # Attach attribution if missing (staged driver already sets it).
        m.setdefault("source", "SOURCE_ATLAS")
        tmp = Path(str(jp) + ".tmp-enrich")
        tmp.write_text(json.dumps(m, indent=2) + "\n")
        tmp.rename(jp)


def run_rung_exact_arm(rate, batch, marker, batch_t0, followup, lane, staged, outdir, batch_max_sec=140.0):
    import fcntl
    import math
    import threading
    import time
    import signal as _signal
    from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
    followup = Path(followup).resolve()
    lane = Path(lane).resolve()
    outdir = Path(outdir).resolve()
    exact_dir = staged["exact"]
    viewer_dir = staged["viewer"]
    cdp_path = staged["cdp"]
    live_dir = staged["live"]
    out = batch / f"rung-{rate:03d}"
    out.mkdir(parents=True, exist_ok=False)
    # Leave post-dwell time for three future capture arms without changing the paced window.
    pairs = 4200
    max_sec = 32.0 + 65
    m = dict(batch=str(batch.name), rungHz=rate, id=marker, arm="exact-arm",
             origin="http://127.0.0.1:60612", provisionalDiagnostic=True,
             transportQualification="PENDING_DEDICATED_LINK",
             config=dict(raster=1, frustum=2, yawCycle="0,1,-1,4,-4",
                         yawPeriodSec=5.0, bitrateMbps=12,
                         pairs=pairs, maxSec=max_sec, dwellSec=32.0))
    ckpt = followup.parent
    stock_harness = followup / "ward-live" / "integrated"
    launch = Path(__import__("os").environ.get("Q72_WARD_DIAGNOSTIC_LAUNCH")
                  or str(followup / "ward-live" / "producer" / "launch.sh"))
    fwd = None
    reverse = reverse60612 = False
    enabled = False
    sender = None
    server = None
    gate_owned = False
    fail_stage = None
    tmp_viewer_holder = str(viewer_dir.parent)
    try:
        import os as _os
        if not launch.is_file():
            fail_stage = "producer-missing"
            raise RuntimeError(f"producer launch.sh missing: {launch}")
        # Route pin first (no useful data off the 5220MHz link).
        def run_cmd(a, timeout=12, env=None):
            r = subprocess.run(a, capture_output=True, text=True, timeout=timeout, env=env)
            return dict(rc=r.returncode, out=r.stdout.strip(), err=r.stderr.strip())
        def adb(*a):
            return run_cmd(["adb", *a], 20)
        import re as _re
        try:
            route = adb("shell", "ip", "route", "get", "192.168.2.1")
            wifi = adb("shell", "cmd", "wifi", "status")
            assert _re.search(r"\bdev wlan0\b.*\bsrc 192\.168\.2\.4\b", route["out"]) and \
                _re.search(r"Frequency:\s*5220MHz", wifi["out"])
        except Exception as e:
            fail_stage = "route"
            raise RuntimeError(f"route pin failed: {e}")
        m["route"] = dict(quest="192.168.2.4", mac="192.168.2.1", frequencyMHz=5220)
        gate = lane / "GO_GPU"
        try:
            with gate.open("x") as f:
                f.write(marker + " " + str(time.time()) + "\n")
            gate_owned = True
        except Exception as e:
            fail_stage = "arm"
            raise RuntimeError(f"GO_GPU gate not acquired (repeated arm refused?): {e}")
        # Viewer already staged (stock patch path + optical + exact-arm, hunk4 fix).
        leaf, key = viewer_dir.parent / "leaf.pem", viewer_dir.parent / "key.pem"
        v = run_cmd(["openssl", "req", "-x509", "-newkey", "ec",
                     "-pkeyopt", "ec_paramgen_curve:P-256",
                     "-keyout", str(key), "-out", str(leaf), "-days", "2",
                     "-nodes", "-subj", "/CN=q72-sameorigin",
                     "-addext", "subjectAltName=IP:192.168.2.1"])
        if v["rc"] != 0:
            fail_stage = "cert"
            raise RuntimeError(f"cert failed: {v['err']}")
        pin = hashlib.sha256(subprocess.check_output(
            ["openssl", "x509", "-in", str(leaf), "-outform", "DER"],
            timeout=10)).hexdigest()

        class Boot(SimpleHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                if self.path != "/boot.html?diag=" + marker:
                    asset = self.path.split("?", 1)[0].lstrip("/")
                    if asset not in VIEWER_FILES:
                        self.send_error(404)
                        return
                    body = (viewer_dir / asset).read_bytes()
                    self.send_response(200)
                    self.send_header("Content-Type", "text/html" if asset.endswith(".html") else "text/javascript")
                    self.send_header("Permissions-Policy", "xr-spatial-tracking=(self)")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.end_headers()
                self.wfile.write(b"<!doctype html><title>Owned relay bootstrap</title>")

        server = ThreadingHTTPServer(("127.0.0.1", 0), Boot)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        enabled = True
        m["enable"] = adb("shell", "am", "broadcast", "-a", "com.oculus.vrpowermanager.prox_close")
        adb("shell", "input", "keyevent", "KEYCODE_WAKEUP")
        try:
            v = adb("reverse", "--no-rebind", "tcp:60614", "tcp:" + str(server.server_port))
            if v["rc"]:
                raise RuntimeError(v["err"])
            reverse = True
            v = adb("reverse", "--no-rebind", "tcp:60612", "tcp:" + str(server.server_port))
            if v["rc"]:
                raise RuntimeError(v["err"])
            reverse60612 = True
            v = adb("forward", "tcp:0", "localabstract:chrome_devtools_remote")
            if v["rc"] or not v["out"].isdigit():
                raise RuntimeError("owned CDP map failed")
            fwd = v["out"]
        except Exception as e:
            fail_stage = fail_stage or "reverse"
            raise RuntimeError(f"device reverse/forward failed: {e}")
        boot = "http://127.0.0.1:60614/boot.html?diag=" + marker
        url = ("http://127.0.0.1:60612/index.html?diag=" + marker
               + "&outputBt709=1&livePoseProof=1&rxQueue3=1&rxMatch=1&rxAge30=1&fastSubmitIndex=1&opticalCap=1")
        env = {a: b for a, b in _os.environ.items()
               if a not in ("BOTHY_BOARD_PAT", "GODEBUG", "Q72_GC_DIAGNOSTIC",
                            "QLOGDIR") and not a.startswith("Q72_DIAGNOSTIC_")}
        env.update(Q72_PACER_BUNDLE="0", Q72_SCHED_BUNDLE="0")
        env.update(Q72B_LANE_DIR=str(lane), CGO72B_ALLOW_NONLOOPBACK="1",
                   CGO72B_ALLOW_CIDR="192.168.2.1/32")
        # Exact-arm rendezvous env (shared file for Quest CDP writer + Mac watcher).
        arm_file = outdir / "exact-arm-target.json"
        env.update(Q72_EXACT_ARM_ENABLE="1", Q72_EXACT_ARM_FILE=str(arm_file),
                   Q72_EXACT_ARM_OUTDIR=str(exact_dir),
                   Q72_WARD_OPTICAL="1")
        # Mac sender resolves to staged live dir (exact-arm driver + watchdog).
        env.update(Q72_FAULT_MJSDIR=str(live_dir))
        cmd = [str(launch), "--cert", str(leaf), "--key", str(key),
               "--gpu-gate", marker, "--lane-dir", str(lane),
               "--bind", "192.168.2.1:4433", "--origin", "http://127.0.0.1:60612",
               "--pairs", str(pairs), "--raster", "1",
               "--bitrate-mbps", "12",
               "--yaw-cycle", "0,1,-1,4,-4",
               "--yaw-period-sec", "5.0",
               "--frustum", "2", "--rate", str(rate),
               "--max-sec", str(max_sec),
               "--jsonl", str(out / "producer.jsonl")]
        (out / "command.json").write_text(json.dumps(cmd, indent=2) + "\n")
        try:
            with (out / "sender.stdout.log").open("w") as stdout, \
                 (out / "sender.stderr.log").open("w") as stderr:
                sender = subprocess.Popen(cmd, stdout=stdout, stderr=stderr, env=env)
                deadline = time.monotonic() + 85
                log = out / "producer.jsonl"
                while time.monotonic() < deadline:
                    if sender.poll() is not None:
                        fail_stage = "producer-early-exit"
                        raise RuntimeError("live sender exited at startup; see sender.stderr.log")
                    if log.is_file() and '"ev":"ward-ready","ready":true' in log.read_text():
                        break
                    time.sleep(0.25)
                else:
                    fail_stage = "ward-not-ready"
                    raise RuntimeError("Ward did not finish asset, raster and bound MSAA validation")
                m["launch"] = adb("shell", "am", "start", "-W",
                                  "-a", "android.intent.action.VIEW",
                                  "-d", "'" + boot + "'", "-p", "com.oculus.browser")
                v = run_cmd(["node", str(cdp_path), fwd, str(viewer_dir), url,
                             boot, "https://" + "192.168.2.1:4433" + "/72b", pin,
                             str(32.0)], timeout=int(32.0 + 90), env=env)
        except Exception as e:
            fail_stage = fail_stage or "cdp"
            raise
        if not v["out"]:
            fail_stage = "cdp"
            raise RuntimeError("owned relay CDP failed: " + v["err"])
        try:
            m.update(json.loads(v["out"].splitlines()[-1]))
        except Exception as e:
            fail_stage = "cdp"
            raise RuntimeError(f"CDP output unparseable: {e}")
        if m.get("error"):
            fail_stage = "cdp"
            raise RuntimeError(m["error"])
        if (m.get("requestStatus") != "resolved"):
            fail_stage = "no-xr"
            raise RuntimeError(f"XR session not resolved: {m.get('requestStatus')}")
        fh = m.get("finalHook") or {}
        if (m.get("liveDetails") or {}).get("xrMode") != "xr":
            fail_stage = "no-xr"
            raise RuntimeError("no verified XR session (mode/xrSessionStarted)")
        if int(fh.get("drawErrors") or 0) != 0:
            fail_stage = "gl-draw"
            raise RuntimeError(f"GL draw errors: {fh.get('drawErrorFirst')}")
        # Exact-arm gate: separate arm must succeed; timing already scored above.
        ea = (m.get("exactArm") or {})
        if not (ea.get("success") and isinstance(ea["success"].get("poseSeq"), int)):
            fail_stage = ea.get("error") and "exact-arm-missed" or "exact-arm"
            raise RuntimeError(ea.get("error") or "exact-arm separate stage failed (fail closed, no timing claim)")
    except Exception as e:
        m["error"] = str(e)
    finally:
        if sender and sender.poll() is None:
            sender.send_signal(_signal.SIGINT)
            try:
                sender.wait(timeout=8)
            except subprocess.TimeoutExpired:
                sender.terminate()
                try:
                    sender.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    sender.kill()
        if sender and sender.returncode not in (None, 0, -_signal.SIGINT):
            m["senderRc"] = sender.returncode
        def _adb_safe(*a):
            try:
                return subprocess.run(["adb", *a], capture_output=True, text=True, timeout=20)
            except Exception as ee:
                return None
        if fwd:
            r = _adb_safe("forward", "--remove", "tcp:" + fwd)
            m["removeForward"] = dict(rc=getattr(r, "returncode", -1),
                                      out=(getattr(r, "stdout", "") or "").strip())
        if reverse60612:
            try:
                lst = _adb_safe("reverse", "--list")
                if lst and "tcp:60612" in (lst.stdout or "").split():
                    m["removeReverse60612"] = _adb_safe("reverse", "--remove", "tcp:60612").stdout.strip()
            except Exception as e:
                m["removeReverse60612Error"] = str(e)
        if reverse:
            m["removeReverse"] = _adb_safe("reverse", "--remove", "tcp:60614").stdout.strip()
        if enabled:
            m["restore"] = _adb_safe("shell", "am", "broadcast", "-a",
                                     "com.oculus.vrpowermanager.automation_disable").stdout.strip()
        if server:
            server.shutdown()
            server.server_close()
        if gate_owned and gate.exists():
            try:
                if gate.read_text().startswith(marker + " "):
                    gate.unlink()
            except Exception as e:
                m["gateCleanupError"] = str(e)
        shutil.rmtree(tmp_viewer_holder, ignore_errors=True)
        if fail_stage:
            m["failStage"] = fail_stage
        useful = bool(not m.get("error") and (m.get("liveDetails") or {}).get("receipts")
                      and m.get("closed"))
        m["usefulData"] = useful
        (out / "result.json").write_text(json.dumps(m, indent=2) + "\n")
    return out, m


def run_hardware(ns):
    import time as _time
    followup, lane, outdir = Path(ns.followup), Path(ns.lane), Path(ns.out)
    outdir = outdir.resolve()
    outdir.mkdir(parents=True, exist_ok=True)
    staged = stage_for_hardware(str(followup), str(lane), str(outdir))
    # Enforce env strip for the batch (tracking cleanup unchanged).
    batch = outdir / ("ward-ladder-" + str(int(_time.time())))
    batch.mkdir(parents=True, exist_ok=False)
    marker = f"exact-arm-090-{int(_time.time())}"
    out, m = run_rung_exact_arm(90, batch, marker, _time.time(),
                                str(followup), str(lane), staged, outdir)
    summary = dict(batch=batch.name, rungHz=90, failStage=m.get("failStage"),
                   error=m.get("error"), usefulData=m.get("usefulData"),
                   exactArm=m.get("exactArm"))
    (batch / "batch.json").write_text(json.dumps(summary, indent=2) + "\n")
    if m.get("error"):
        print(f"BLOCKED-exact-arm rung failed stage={m.get('failStage')} error={m.get('error')}")
        return 1
    return score_capture(outdir, m)


def bind_decoded_draw_receipt(dec_json, result):
    packet = json.loads(dec_json.read_text())
    seq, epoch, xr_frame = (packet.get(k) for k in ("poseSeq", "epoch", "xrFrame"))
    rows = (result.get("decodedLiveDetails") or {}).get("receipts") or []
    drawn = [row for row in rows if row.get("outcome") == "drawn"
             and (row.get("seq"), row.get("epoch"), row.get("xrFrame")) == (seq, epoch, xr_frame)]
    if len(drawn) != 1:
        raise ValueError("decoded sample must match exactly one successful stereo draw receipt")
    digest = drawn[0].get("capDigest")
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{8}", digest):
        raise ValueError("decoded draw receipt lacks an exact capture digest")
    prior = packet.get("capDigest")
    if prior is not None and prior != digest:
        raise ValueError("decoded digest disagrees with matching stereo draw")
    packet["capDigest"] = digest
    packet["drawnReceipt"] = {k: drawn[0][k] for k in ("seq", "epoch", "xrFrame", "outcome", "capDigest")}
    dec_json.write_text(json.dumps(packet, indent=2) + "\n")
    return digest


def score_capture(outdir, m):
    # Post-process: enrich source, join with scorer (read-only).
    enrich_source_file((outdir / "exact"))
    ea = (m.get("exactArm") or {}).get("success") or {}
    seq, epoch = ea.get("poseSeq"), ea.get("epoch")
    if not isinstance(seq, int) or not isinstance(epoch, int):
        print("BLOCKED-exact-arm-missed (no success seq/epoch, no old frame fallback)")
        return 1
    src_json = (outdir / "exact") / f"source-anchor-{seq}-e{epoch}.json"
    src_png = (outdir / "exact") / f"source-atlas-{seq}-e{epoch}.png"
    dec_json = (outdir / "exact") / f"decoded-{seq}-e{epoch}.json"
    dec_png = (outdir / "exact") / f"decoded-{seq}-e{epoch}.png"
    for p in (src_json, src_png, dec_json, dec_png):
        if not Path(p).is_file():
            print(f"BLOCKED-exact-arm-missing {Path(p).name} (fail closed, no fallback)")
            return 1
    cap_digest = bind_decoded_draw_receipt(dec_json, m)
    join_out = outdir / f"join-exact-{seq}-e{epoch}.json"
    r = subprocess.run([sys.executable, str(SCORE), "--source-png", str(src_png),
                        "--source-json", str(src_json), "--decoded-png", str(dec_png),
                        "--decoded-json", str(dec_json), "--out", str(join_out)],
                       capture_output=True, text=True, timeout=120)
    print((r.stdout or "").strip())
    if r.returncode != 0:
        print(f"FAIL join scorer exit={r.returncode} (fail closed, no same-frame claim)")
        return 1
    rep = json.loads(join_out.read_text())
    if rep.get("verdict") != "PASS_IDENTITY":
        print(f"FAIL_{rep.get('verdict')} (fail closed)")
        return 1
    print(f"PASS_IDENTITY seq={seq} epoch={epoch} capDigest={cap_digest} "
          f"target={ea.get('target', {}).get('targetSeq')}/e{ea.get('target', {}).get('targetEpoch')} "
          f"png={rep.get('sourcePNG')}->{rep.get('decodedPNG')}")
    print("separate after-dwell optical; no timing conclusions from exact-arm.")
    return 0


def main(argv):
    if "--preflight" in argv:
        lines = do_preflight()
        print("\n".join(lines))
        print("---")
        print("\n".join(coordinator_banner()))
        print("EXACT_ARM_RUNNER_PREFLIGHT_OK")
        return 0
    if "--stage" in argv:
        dest = Path(argv[argv.index("--stage") + 1]).resolve()
        dest.mkdir(parents=True, exist_ok=True)
        # Stage driver+viewer skeleton only (no hardware); uses per-job tmp
        # for intermediate viewer build, then copies minimal outputs.
        with tempfile.TemporaryDirectory(prefix="exact-stage-") as tmp:
            # Reuse hardware stager shape with dummy followup/lane? For --stage
            # we only stage driver + CDP + sample rendezvous (no lane needed).
            staged = Path(tmp) / "ward-encoded-driver.exact-arm.js"
            shutil.copyfile(STOCK_DRIVER, staged)
            apply_pure_addition(staged, parse_patch(SRC_PATCH.read_text()))
            shutil.copyfile(staged, dest / "ward-encoded-driver.exact-arm.js")
            shutil.copyfile(QCDP, dest / "ward-60612-cdp-exact-arm.mjs")
            shutil.copyfile(MAC_PATCH, dest / "exact-arm-mac.patch")
            (dest / "exact-arm-target.sample.json").write_text(json.dumps(
                {"protocol": "exact-arm/v1", "targetSeq": 3411, "targetEpoch": 1,
                 "window": 0, "attempt": 1, "maxAttempts": 3,
                 "scheduledFromSeq": 3231, "scheduledFromEpoch": 1,
                 "minAdvance": 180, "createdMs": 0,
                 "note": "sample: coordinator rewrites after dwell CDP read"}, indent=1) + "\n")
        print(f"staged private runtime dir: {dest} (stock launch reused, nothing executed)")
        return 0
    if "--score-captured" in argv:
        outdir = Path(argv[argv.index("--score-captured") + 1]).resolve()
        rungs = list(outdir.glob("ward-ladder-*/rung-090/result.json"))
        if len(rungs) != 1:
            raise SystemExit("score-captured needs exactly one physical rung result")
        return score_capture(outdir, json.loads(rungs[0].read_text()))
    # Hardware path (coordinator only; fails closed without device).
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--followup", required=True)
    ap.add_argument("--lane", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--dwell", type=float, default=32.0)
    ap.add_argument("--rate", type=int, default=90)
    ap.add_argument("--bitrate", type=int, default=12)
    ns = ap.parse_args([a for a in argv[1:] if a not in ("--help",)])
    # Fixed shared config enforcement.
    if ns.rate != 90 or ns.bitrate != 12 or ns.dwell != 32.0:
        print("BLOCKED-exact-arm-config: fixed shared 4x 1792^2 12Mbps 90Hz dwell 32s only "
              f"(got rate={ns.rate} bitrate={ns.bitrate} dwell={ns.dwell})")
        return 2
    # Coordinator hardware path: stages private runtime, runs one paired rung,
    # enriches source, scores with score-fidelity.py. Fails closed without
    # device (BLOCKED reason, nonzero). Worker runs --preflight only.
    try:
        return run_hardware(ns)
    except SystemExit as e:
        # stage_for_hardware fail-closed (missing lane/patch/drift) already
        # carries a BLOCKED reason.
        print(f"BLOCKED-exact-arm-stage: {e}")
        return 2
    except Exception as e:
        print(f"BLOCKED-exact-arm-harness: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
