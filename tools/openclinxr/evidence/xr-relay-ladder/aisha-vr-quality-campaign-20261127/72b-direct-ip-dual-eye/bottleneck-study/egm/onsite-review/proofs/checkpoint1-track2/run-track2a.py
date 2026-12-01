#!/usr/bin/env python3
"""Track2A bounded owned physical Quest XR probe (harness only, no optics claim).

Single invocation: serves a COPY of the (viewer-worker-patched) viewer over a
fixed trusted loopback origin, bootstraps the real Quest browser tab via the
existing official ADB/CDP path, removes the ADB reverse route before media
opens, starts the EXACT sealed baseline sender
(.../qos-setup/fixture-replay-qos-bundle) with fixture files under the ORIG
coordinator-build, triggers ONE real XR session request via a trusted CDP
mouse click (user gesture; platform permission is never auto-approved), then
runs a short bounded witness poll and reports the FIRST blocked stage:

  preflight | endpoint-route | layer-context | permission | display | optics
  | witness-complete

Implementation only: the coordinator runs the hardware. No device settings
are changed, no network beyond the existing Mac<->Quest hotspot, no commits,
no board, no credentials. Every JSON artifact carries provisionalDiagnostic
+ transportQualification PENDING_DEDICATED_LINK.

Static-only verification (no hardware): --help, --plan, py_compile.
"""
import argparse
import fcntl
import hashlib
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
SEALED_DEFAULT = Path(
    "/Users/patrick/.codex/worktrees/72b-onsite-qos/tools/openclinxr/evidence"
    "/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye"
    "/bottleneck-study/egm/onsite-review/proofs/qos-setup/fixture-replay-qos-bundle")
ORIG_LANE = Path(
    "/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools"
    "/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127"
    "/72b-direct-ip-dual-eye")
ORIG_CB_DEFAULT = ORIG_LANE / "coordinator-build"
ORIG_VIEWER_DEFAULT = ORIG_LANE / "viewer"

MAC_IP_DEFAULT = "192.168.2.1"
QUEST_IP_DEFAULT = "192.168.2.4"
WT_PORT_DEFAULT = 4433  # WebTransport port; radio frequency (5220 MHz) is separate
WIFI_FREQ_REQUIRED = 5220  # MHz numeric only; never persist SSID text
SEALED_BINARY_SHA = "bdc1dcd23bf62c7266a877d78f9a0a4f90d626357eb19c2a173ebc5ff493f0ab"
SEALED_FIX_L_SHA = "d8f17b2f59bf06638966ae719711eaa96351ab4abc3330c2bd663d64039e936f"
SEALED_FIX_R_SHA = "e824cc99bad38fd461259093ac5500f471701f04c5963621f7ce6c1bc010dc38"
BOOT_PORT = 62843       # Mac loopback server (fixed trusted route)
HEADSET_PORT = 60614    # device-side port, ADB-reverse only for bootstrap
ORIGIN = f"http://127.0.0.1:{HEADSET_PORT}"
MARKER_RE = re.compile(r"^[a-z0-9-]{1,44}$")
LOCK_PATH = ORIG_LANE.parent / ".gpu.lock"  # existing campaign lock only
STAGES = ("preflight", "endpoint-route", "layer-context", "permission",
          "display", "optics", "witness-complete")
RASTER_WB = {"1680x1760": (1680, 1760), "1792x1792": (1792, 1792)}

MIME = {".html": "text/html; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
        ".js": "text/javascript; charset=utf-8", ".json": "application/json",
        ".wasm": "application/wasm"}


def stamp(obj):
    obj["provisionalDiagnostic"] = True
    obj["transportQualification"] = "PENDING_DEDICATED_LINK"
    return obj


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def run(cmd, timeout=30, env=None, cwd=None):
    try:
        r = subprocess.run(cmd, capture_output=True, text=True,
                           timeout=timeout, env=env, cwd=cwd)
        return r.returncode, r.stdout, r.stderr
    except subprocess.TimeoutExpired as e:
        out = e.stdout.decode() if isinstance(e.stdout, bytes) else (e.stdout or "")
        err = e.stderr.decode() if isinstance(e.stderr, bytes) else (e.stderr or "")
        return 124, out, err + "\n[TIMEOUT]"
    except FileNotFoundError as e:
        return 127, "", str(e)


def adb(*args, timeout=10):
    return run(["adb", *args], timeout=timeout)


def parse_args(argv):
    p = argparse.ArgumentParser(description="Track2A bounded owned XR probe (harness only).")
    p.add_argument("--out", required=True, help="new/empty output dir for this run")
    p.add_argument("--marker", required=True, help="exact owned ?diag= marker [a-z0-9-]{1,44}")
    p.add_argument("--mac-ip", default=MAC_IP_DEFAULT)
    p.add_argument("--quest-ip", default=QUEST_IP_DEFAULT)
    p.add_argument("--wt-port", type=int, default=WT_PORT_DEFAULT)
    p.add_argument("--raster", default="1792x1792", choices=tuple(RASTER_WB))
    p.add_argument("--binary", default=str(SEALED_DEFAULT), help="exact sealed sender binary")
    p.add_argument("--orig-viewer", default=str(ORIG_VIEWER_DEFAULT))
    p.add_argument("--orig-coordinator-build", default=str(ORIG_CB_DEFAULT))
    p.add_argument("--witness-secs", type=float, default=20.0)
    p.add_argument("--plan", action="store_true", help="read-only: print static plan, run nothing")
    return p.parse_args(argv)


def plan_text(a):
    return "\n".join([
        "run-track2a PLAN (read-only; no hardware, no output, no lock):",
        f"  sealed={a.binary} sha={SEALED_BINARY_SHA}",
        f"  fixtures={a.orig_coordinator_build}/fixtures/quest72b-{a.raster}.{{L,R}}.q72f",
        f"  sealed1792 L={SEALED_FIX_L_SHA} R={SEALED_FIX_R_SHA}",
        f"  viewer-copy={a.orig_viewer} -> <out>/viewer-srv (+ ../viewer.patch REQUIRED)",
        f"  endpoints: mac={a.mac_ip} quest={a.quest_ip} dev=wlan0 src={a.quest_ip} wt-port={a.wt_port}",
        f"  wifi: Frequency numeric only == {WIFI_FREQ_REQUIRED} (fail closed; no SSID persisted)",
        f"  trusted-origin={ORIGIN} marker={a.marker}&outputBt709=1 raster={a.raster}",
        "  lock: ORIG_LANE.parent/.gpu.lock (a+; existing campaign lock only)",
        "  env: scrub Q72_DIAGNOSTIC_*, force Q72_SCHED_BUNDLE=0 Q72_PACER_BUNDLE=0 (0 observer)",
        "  order: lock -> endpoint-verify(route dev/src + wifi Frequency) -> copy+patch(REQUIRED)",
        "    -> cert -> serve(loopback,self-xr-policy) -> adb-reverse-list-ok -> --no-rebind",
        "    -> am-start -> cdp-probe(opt-in diag+outputBt709=1) -> reverse-remove-verified",
        "    -> sender-start(stderr-tracked) -> trusted-click -> witness-poll(separate reason)",
        "  XR: Input.dispatchMouseEvent on #start (real gesture); never grantPermissions;",
        "    first blocked stage of layer-context/permission/display/optics wins.",
    ])


CDP_HELPER = r"""// generated by run-track2a.py into <out>/ (owned run only).
const [port, origin, marker, action, extraRaw] = process.argv.slice(2);
const extra = extraRaw ? JSON.parse(extraRaw) : {};
const T = 8000;
async function tabs() {
  const r = await fetch(`http://127.0.0.1:${port}/json/list`, {signal: AbortSignal.timeout(5000)});
  return r.json();
}
function owned(list) {
  return (Array.isArray(list) ? list : []).find((t) => {
    try { const u = new URL(t.url); return u.origin === new URL(origin).origin && u.searchParams.get('diag') === marker; }
    catch { return false; }
  });
}
function fail(status, detail) { console.log(JSON.stringify({ok: false, status, detail: String(detail ?? '').slice(0, 500)})); process.exitCode = 2; }
function openWs(url) {
  return new Promise((ok, bad) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => { try { ws.close(); } catch {} bad(Error('CDP open timeout')); }, T);
    ws.addEventListener('open', () => { clearTimeout(timer); ok(ws); }, {once: true});
    ws.addEventListener('error', () => { clearTimeout(timer); bad(Error('CDP connect failed')); }, {once: true});
  });
}
function send(ws, method, params) {
  return new Promise((ok, bad) => {
    const timer = setTimeout(() => bad(Error(`${method} deadline`)), T);
    const onMsg = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.id !== 1) return;
      clearTimeout(timer); ws.removeEventListener('message', onMsg);
      m.error ? bad(Error(m.error.message)) : ok(m.result);
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({id: 1, method, params}));
  });
}
async function evaluate(ws, expr, awaitPromise) {
  const r = await send(ws, 'Runtime.evaluate', {expression: expr, returnByValue: true, awaitPromise: !!awaitPromise});
  return r?.result?.value ?? null;
}
const PROBE = `({secure: window.isSecureContext, hidden: document.hidden, vis: document.visibilityState, ready: document.readyState === 'complete' && !!document.getElementById('start'), transport: typeof WebTransport, decode: typeof VideoDecoder, xr: (typeof navigator !== 'undefined' && !!navigator.xr) ? (typeof navigator.xr.requestSession) : 'absent'})`;
const WITNESS = `(async () => { const o = {secure: window.isSecureContext === true, hidden: document.hidden === true, vis: document.visibilityState, hasXR: !!(typeof navigator !== 'undefined' && navigator.xr), logTail: (document.getElementById('log')?.textContent ?? '').slice(-2000), metrics: null, hook: null}; try { o.metrics = JSON.parse(document.getElementById('metrics')?.textContent ?? 'null'); } catch {} try { if (typeof window.__q72diag === 'function') o.hook = await window.__q72diag(); else if (typeof window.__q72track2a === 'function') o.hook = window.__q72track2a(); else o.hook = window.__q72track2a ?? null; } catch (e) { o.hookError = String(e && e.message || e).slice(0, 200); } return o; })()`;
try {
  const list = await tabs();
  const tab = owned(list);
  if (!tab) { fail('no-owned-tab', 'no tab matches origin + diag marker (refusing implicit tab)'); }
  else if (action === 'close-owned') {
    try { await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`, {signal: AbortSignal.timeout(5000)}); } catch {}
    console.log(JSON.stringify({ok: true, action: 'close-owned', id: tab.id}));
  } else {
    if (!tab.webSocketDebuggerUrl) fail('no-debugger-url', 'owned tab has no debugger URL');
    const ws = await openWs(tab.webSocketDebuggerUrl);
    try {
      if (action === 'probe') {
        const v = await evaluate(ws, PROBE, false);
        console.log(JSON.stringify({ok: true, action: 'probe', state: v, url: tab.url, id: tab.id}));
      } else if (action === 'click-start') {
        await send(ws, 'Target.activateTarget', {targetId: tab.id}).catch(() => {});
        const r = await evaluate(ws, `(() => { const el = document.getElementById('start'); if (!el) return null; const b = el.getBoundingClientRect(); return {x: b.x + b.width / 2, y: b.y + b.height / 2, disabled: el.disabled}; })()`, false);
        if (!r) fail('no-start-button', '#start missing in owned page');
        if (r.disabled) fail('start-disabled', 'start button disabled; refusing implicit state');
        await send(ws, 'Input.dispatchMouseEvent', {type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1});
        await send(ws, 'Input.dispatchMouseEvent', {type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1});
        console.log(JSON.stringify({ok: true, action: 'click-start', at: r}));
      } else if (action === 'witness') {
        const v = await evaluate(ws, WITNESS, true);
        console.log(JSON.stringify({ok: true, action: 'witness', state: v}));
      } else fail('bad-action', action);
    } finally { try { ws.close(); } catch {} }
  }
} catch (e) { fail('cdp-failed', e?.message ?? e); }
"""


def classify_witness(state):
    """Return (blockedStage|None, detail). None = keep polling."""
    if not isinstance(state, dict):
        return None, "unparseable witness state"
    if state.get("secure") is not True:
        return "layer-context", "window.isSecureContext false in owned page"
    hook = state.get("hook")
    if isinstance(hook, dict):
        st = hook.get("stage")
        if st in ("layer-context", "permission", "display", "optics", "witness-complete"):
            det = str(hook.get("detail", ""))[:300]
            return (("witness-complete" if st == "witness-complete" else st),
                    det or f"patched-viewer hook stage={st}")
        # viewer-worker diagSnapshot vocabulary (async __q72diag): map actual
        # native fields to the first blocked stage; never claim optics proof.
        if hook.get("xrSessionStarted") is True:
            frames = hook.get("xrFrames", 0) or 0
            paired = hook.get("paired", 0) or 0
            if frames > 0 and paired > 0:
                return ("witness-complete",
                        f"xrSessionStarted refSpace={hook.get('xrRefSpace')} "
                        f"xrFrames={frames} xrDraws={hook.get('xrDraws')} paired={paired}")
            if frames > 0:
                return "optics", (f"native XR frames flowing (xrFrames={frames}) but "
                                   f"no decoded pairs yet (paired={paired}); first block: optics")
            return "display", ("native session started but no XR frames yet "
                               f"(refSpace={hook.get('xrRefSpace')}); first block: display")
        if hook.get("running") is True and hook.get("mode") == "xr":
            return None, "xr viewer running, session not yet started (permission gate?)"
        if hook.get("ok") is True:
            return None, "hook ok"
    log = str(state.get("logTail", ""))
    low = log.lower()
    if "no navigator.xr" in log:
        return "layer-context", (log.strip().splitlines()[-1][:300] if log.strip()
                                  else "no navigator.xr")
    if "insecure-context" in low or "issecurecontext" in low:
        return "layer-context", log.strip().splitlines()[-1][:300] if log.strip() else "insecure context"
    for sig in ("notallowederror", "permission denied", "permissiondismissed",
                "permission dismissed", "not-supportederror", "notsupportederror",
                "immersive-vr not supported", "xr session request failed"):
        if sig in low:
            tail = log.strip().splitlines()[-1][:300] if log.strip() else sig
            return "permission", tail
    if state.get("hidden") is True:
        return "display", "owned page hidden during witness (no visible condition)"
    m = state.get("metrics")
    if isinstance(m, dict):
        if m.get("xrFrames", m.get("xrFrameCount", 0)) or m.get("frames", 0):
            return None, "frames flowing"
    if re.search(r"started xr|session started|xr session|webxr.*(start|session)|projlayer|projection layer", low):
        if re.search(r"frame|draw|submit|pair", low):
            return None, "xr session signs in log"
        return "display", (log.strip().splitlines()[-1][:300] if log.strip() else "session without frames")
    return None, "no terminal signal yet"


def main(argv=None):
    args = parse_args(argv)
    if args.plan:
        print(plan_text(args))
        return 0
    if not MARKER_RE.fullmatch(args.marker or ""):
        print("run-track2a: ERROR --marker must match [a-z0-9-]{1,44}", file=sys.stderr)
        return 2
    if not (1024 <= args.wt_port <= 65535):
        print("run-track2a: ERROR --wt-port must be 1024..65535", file=sys.stderr)
        return 2
    if not (1.0 <= args.witness_secs <= 120.0):
        print("run-track2a: ERROR --witness-secs must be 1..120", file=sys.stderr)
        return 2

    out = Path(args.out).resolve()
    if out.exists() and any(out.iterdir()):
        print(f"run-track2a: ERROR --out not new/empty (refusing overwrite): {out}", file=sys.stderr)
        return 2
    out.mkdir(parents=True, exist_ok=True)

    summary = stamp({"tool": "run-track2a", "marker": args.marker,
                     "macIp": args.mac_ip, "questIp": args.quest_ip,
                     "wtPort": args.wt_port, "raster": args.raster,
                     "trustedOrigin": ORIGIN, "blockedStage": "preflight",
                     "reason": "", "stages": {}})
    def dump_summary():
        (out / "summary.json").write_text(json.dumps(summary, indent=1) + "\n")

    binary, orig_cb, orig_viewer = Path(args.binary), Path(args.orig_coordinator_build), Path(args.orig_viewer)
    if not (binary.is_file() and os.access(binary, os.X_OK)):
        summary["reason"] = f"sealed sender not executable: {binary}"
        dump_summary(); return 2
    w, h = RASTER_WB[args.raster]
    fix_dir = orig_cb / "fixtures"
    fix_l = fix_dir / f"quest72b-{args.raster}.L.q72f"
    fix_r = fix_dir / f"quest72b-{args.raster}.R.q72f"
    for p in (fix_l, fix_r):
        if not (p.is_file() and p.stat().st_size > 0):
            summary["reason"] = f"missing sealed fixture (orig coordinator-build untouched): {p}"
            dump_summary(); return 2
    for name in ("index.html", "q72-viewer.mjs", "q72-wire.mjs"):
        if not (orig_viewer / name).is_file():
            summary["reason"] = f"missing orig viewer file (read-only): {orig_viewer / name}"
            dump_summary(); return 2
    for tool in ("adb", "node", "openssl"):
        if shutil.which(tool) is None:
            summary["reason"] = f"missing required system tool: {tool}"
            dump_summary(); return 2
    summary["sealed"] = {"binary": str(binary), "sha256": sha256_file(binary),
                         "fixtures": {n: sha256_file(p) for n, p in
                                      (("L", fix_l), ("R", fix_r))}}
    if summary["sealed"]["sha256"] != SEALED_BINARY_SHA:
        summary["reason"] = "sealed binary SHA mismatch (refusing unpinned input)"
        dump_summary(); return 2
    if args.raster == "1792x1792":
        if (summary["sealed"]["fixtures"]["L"] != SEALED_FIX_L_SHA
                or summary["sealed"]["fixtures"]["R"] != SEALED_FIX_R_SHA):
            summary["reason"] = "sealed 1792 fixture SHA mismatch (refusing unpinned input)"
            dump_summary(); return 2
    dump_summary()

    try:
        lock_fh = open(LOCK_PATH, "a+")
        fcntl.flock(lock_fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        summary["reason"] = f"hardware mutex held ({LOCK_PATH}); coordinator owns the device"
        dump_summary(); return 2

    sender = None
    server = None
    owned_ports = []
    try:
        # ---- endpoint-route verify (existing hotspot only) ----
        code, dev_out, _ = adb("devices", timeout=10)
        if code != 0 or not re.search(r"\tdevice\b", dev_out):
            summary["blockedStage"] = "endpoint-route"
            summary["reason"] = "no authorized ADB device (coordinator runs hardware)"
            dump_summary(); return 2
        code, route, route_err = adb("shell", "ip", "route", "get", args.mac_ip, timeout=10)
        if code != 0:
            summary["blockedStage"] = "endpoint-route"
            summary["reason"] = f"ip route get failed: {(route_err or route or '')[:200]}"
            dump_summary(); return 2
        mdev = re.search(r"\bdev ([\w.\-]+)", route or "")
        msrc = re.search(r"\bsrc (\d+\.\d+\.\d+\.\d+)", route or "")
        dev = mdev.group(1) if mdev else None
        rsrc = msrc.group(1) if msrc else None
        # ip addr may be inaccessible on device; best-effort only, never required.
        try:
            _, addr, _ = adb("shell", "ip", "addr", "show", "wlan0", timeout=10)
        except Exception:
            addr = ""
        addr = addr or ""
        # wifi radio proof: numeric Frequency only; fail closed unless 5220; never persist SSID.
        wcode, wout, werr = adb("shell", "cmd", "wifi", "status", timeout=10)
        if wcode != 0:
            summary["blockedStage"] = "endpoint-route"
            summary["reason"] = f"wifi status unavailable: {(werr or wout or '')[:200]}"
            dump_summary(); return 2
        mfreq = re.search(r"Frequency[:\s]+(\d+)", wout or "")
        freq = int(mfreq.group(1)) if mfreq else None
        if freq != WIFI_FREQ_REQUIRED:
            summary["blockedStage"] = "endpoint-route"
            summary["reason"] = (f"wifi frequency not pinned: got {freq} "
                                 f"(want {WIFI_FREQ_REQUIRED})")
            dump_summary(); return 2
        summary["stages"]["endpoint-route"] = {"routeDev": dev, "routeSrc": rsrc,
                                               "wifiFrequency": freq,
                                               "wlan0HasQuestIpBestEffort": args.quest_ip in addr}
        (out / "link-preflight.json").write_text(json.dumps(stamp(
            {"macIp": args.mac_ip, "questIp": args.quest_ip, "routeDev": dev,
              "routeSrc": rsrc, "wifiFrequency": freq}), indent=1) + "\n")
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            s.bind((args.mac_ip, 0)); s.close()
        except OSError as e:
            summary["blockedStage"] = "endpoint-route"
            summary["reason"] = f"mac endpoint {args.mac_ip} not local: {e}"
            dump_summary(); return 2
        if dev != "wlan0" or rsrc != args.quest_ip:
            summary["blockedStage"] = "endpoint-route"
            summary["reason"] = (f"hotspot route mismatch: dev={dev} src={rsrc} "
                                 f"(want wlan0/{args.quest_ip})")
            dump_summary(); return 2
        try:
            t = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            t.bind((args.mac_ip, args.wt_port)); t.close()
        except OSError:
            summary["blockedStage"] = "endpoint-route"
            summary["reason"] = f"wt port {args.wt_port} busy on {args.mac_ip}"
            dump_summary(); return 2

        # ---- copy viewer + apply viewer-worker patch (originals untouched) ----
        srv = out / "viewer-srv"
        srv.mkdir()
        for name in ("index.html", "q72-viewer.mjs", "q72-wire.mjs",
                     "q72-reproject.mjs", "q72-wgpu-live-probe.mjs"):
            shutil.copyfile(orig_viewer / name, srv / name)
        patch = HERE / "viewer.patch"
        if not patch.is_file():
            summary["reason"] = "viewer.patch required but absent (viewer worker owns it)"
            dump_summary(); return 2
        code, po, pe = run(["patch", "-p1", "--dry-run", "-i", str(patch)],
                           timeout=30, cwd=str(srv))
        if code != 0:
            summary["reason"] = f"viewer.patch dry-run refused (originals untouched): {(pe or po or '')[:300]}"
            dump_summary(); return 2
        code, po, pe = run(["patch", "-p1", "-i", str(patch)], timeout=30, cwd=str(srv))
        if code != 0:
            summary["reason"] = f"viewer.patch apply failed: {(pe or po or '')[:300]}"
            dump_summary(); return 2
        summary["viewerPatchApplied"] = True
        code, nco, _ = run(["node", "--check", str(srv / "q72-viewer.mjs")], timeout=30)
        if code != 0:
            summary["reason"] = f"copied q72-viewer.mjs fails node --check: {nco[:300]}"
            dump_summary(); return 2

        # ---- leaf cert (openssl only) + pin ----
        creds = out / "creds"
        creds.mkdir(exist_ok=True)
        leaf, key = creds / "leaf.pem", creds / "key.pem"
        code, _, se = run(["openssl", "req", "-x509", "-newkey", "ec",
                           "-pkeyopt", "ec_paramgen_curve:P-256",
                           "-keyout", str(key), "-out", str(leaf),
                           "-days", "2", "-nodes", "-subj", "/CN=track2a",
                           "-addext", f"subjectAltName=IP:{args.mac_ip}"], timeout=30)
        if code != 0 or not (leaf.is_file() and key.is_file()):
            summary["reason"] = f"openssl leaf cert failed: {se[:300]}"
            dump_summary(); return 2
        der = subprocess.run(["openssl", "x509", "-in", str(leaf), "-outform", "DER"],
                             capture_output=True, timeout=30).stdout
        pin = hashlib.sha256(der).hexdigest()
        if len(pin) != 64:
            summary["reason"] = "cert pin derivation failed"
            dump_summary(); return 2
        summary["certPinPrefix"] = pin[:16] + "..."

        # ---- serve copied viewer: self xr-spatial-tracking (old bootstrap denies) ----
        marker = args.marker
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass
            def do_GET(self):
                target = urlsplit(self.path)
                rel = target.path.lstrip("/").split("/")
                if ".." in rel or not rel or rel == [""]:
                    self.send_error(404); return
                if target.path in ("/", ""):
                    self.send_response(302)
                    self.send_header("Location", f"/index.html?diag={marker}&outputBt709=1")
                    self.end_headers(); return
                if target.path == "/index.html":
                    from urllib.parse import parse_qs
                    qs = parse_qs(target.query)
                    if qs.get("diag") != [marker] or qs.get("outputBt709") != ["1"]:
                        self.send_error(404); return
                f = srv.joinpath(*rel)
                try:
                    resolved = f.resolve()
                    if resolved != srv and srv not in resolved.parents:
                        self.send_error(404); return
                    if not resolved.is_file():
                        self.send_error(404); return
                    body = resolved.read_bytes()
                except OSError:
                    self.send_error(404); return
                ctype = MIME.get(f.suffix.lower(), "application/octet-stream")
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Permissions-Policy", "xr-spatial-tracking=(self)")
                self.end_headers()
                self.wfile.write(body)
        server = ThreadingHTTPServer(("127.0.0.1", BOOT_PORT), Handler)
        threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.2},
                         daemon=True).start()
        code, co, coe = run(["curl", "-fs", f"http://127.0.0.1:{BOOT_PORT}/index.html?diag={marker}&outputBt709=1",
                           "-o", os.devnull], timeout=15)
        if code != 0:
            summary["reason"] = f"local viewer server did not answer pinned candidate (diag+outputBt709=1): {(coe or co or '')[:200]}"
            dump_summary(); return 2

        # ---- ADB reverse (bootstrap only), owned-port guard ----
        code, rev, rev_err = adb("reverse", "--list", timeout=10)
        if code != 0:
            summary["blockedStage"] = "endpoint-route"
            summary["reason"] = f"adb reverse --list failed: {(rev_err or rev or '')[:200]}"
            dump_summary(); return 2
        if re.search(rf"tcp:{HEADSET_PORT}\b", rev or ""):
            summary["blockedStage"] = "endpoint-route"
            summary["reason"] = f"bootstrap port tcp:{HEADSET_PORT} already owned; refusing"
            dump_summary(); return 2
        url = f"{ORIGIN}/index.html?diag={marker}&outputBt709=1"
        rcode, _, rerr = adb("reverse", "--no-rebind", f"tcp:{HEADSET_PORT}", f"tcp:{BOOT_PORT}", timeout=10)
        if rcode != 0:
            summary["blockedStage"] = "endpoint-route"
            summary["reason"] = f"adb reverse --no-rebind failed: {(rerr or '')[:200]}"
            dump_summary(); return 2
        owned_ports.append(f"reverse:tcp:{HEADSET_PORT}")
        code, fwd, _ = adb("forward", "tcp:0", "localabstract:chrome_devtools_remote", timeout=10)
        cdp_port = (fwd or "").strip().splitlines()[-1].strip() if code == 0 else ""
        if not re.fullmatch(r"\d+", cdp_port or ""):
            summary["blockedStage"] = "endpoint-route"
            summary["reason"] = "no owned CDP port from adb forward"
            dump_summary(); return 2
        owned_ports.append(f"forward:tcp:{cdp_port}")

        helper = out / "cdp-track2a.mjs"
        helper.write_text(CDP_HELPER)
        def cdp(action, extra=None, timeout=30):
            cmd = ["node", str(helper), cdp_port, ORIGIN, marker, action,
                   json.dumps(extra or {})]
            code, so, se = run(cmd, timeout=timeout)
            try:
                doc = json.loads((so or "").strip().splitlines()[-1])
            except (ValueError, IndexError):
                doc = {"ok": False, "status": "cdp-unparseable", "detail": (se or so or "")[:300]}
            return code, doc

        launch_rc, launch_out, launch_err = adb(
            "shell", "am", "start", "-W", "-a", "android.intent.action.VIEW",
            "-d", "'" + url + "'", "-p", "com.oculus.browser", timeout=20)
        (out / "launch.json").write_text(json.dumps(stamp(
            {"status": launch_rc, "output": launch_out[:800], "error": launch_err[:500]})) + "\n")
        if launch_rc != 0 or "Error:" in launch_out or "Error:" in launch_err:
            summary["blockedStage"] = "layer-context"
            summary["reason"] = "Android declined the owned browser intent; see launch.json"
            dump_summary(); return 0
        probe = None
        for _ in range(28):
            code, probe = cdp("probe")
            state = probe.get("state") or {}
            if probe.get("ok") and state.get("ready") is True and state.get("hidden") is False:
                break
            time.sleep(0.5)
        (out / "bootstrap.json").write_text(json.dumps(stamp(
            {"url": url, "cdpPort": cdp_port, "probe": probe,
             "candidateOptIn": "outputBt709=1"}), indent=1) + "\n")
        if not probe.get("ok"):
            summary["blockedStage"] = "layer-context"
            summary["reason"] = f"owned browser tab did not appear: {probe.get('status')}: {probe.get('detail', '')}"[:400]
            dump_summary(); return 0
        # verify candidate actual opt-in in collected snapshot: owned tab URL must
        # carry the exact marker AND outputBt709=1 (never trust implicit tab).
        tab_url = str(probe.get("url") or "")
        if f"diag={marker}" not in tab_url or "outputBt709=1" not in tab_url:
            summary["blockedStage"] = "layer-context"
            summary["reason"] = f"candidate opt-in not verified in snapshot url: {tab_url[:200]}"
            dump_summary(); return 0
        st = probe.get("state", {}) or {}
        summary["stages"]["layer-context"] = st
        if st.get("secure") is not True or st.get("hidden") is not False:
            summary["blockedStage"] = "layer-context"
            summary["reason"] = f"owned page not secure+visible: secure={st.get('secure')} hidden={st.get('hidden')}"
            dump_summary(); return 0
        if st.get("ready") is not True:
            summary["blockedStage"] = "layer-context"
            summary["reason"] = "boot page did not finish loading (#start missing)"
            dump_summary(); return 0
        if st.get("transport") != "function" or st.get("decode") != "function":
            summary["blockedStage"] = "layer-context"
            summary["reason"] = (f"device page lacks APIs: WebTransport={st.get('transport')} "
                                 f"VideoDecoder={st.get('decode')}")
            dump_summary(); return 0
        if st.get("xr") in ("absent", "undefined", False, None):
            summary["blockedStage"] = "layer-context"
            summary["reason"] = "no navigator.xr in owned page (layer context blocked)"
            dump_summary(); return 0

        # ---- ADB reverse removed BEFORE media opens (only recorded acquired port) ----
        rcode, _, rerr = adb("reverse", "--remove", f"tcp:{HEADSET_PORT}", timeout=10)
        lcode, rev2, lerr = adb("reverse", "--list", timeout=10)
        if rcode != 0 or lcode != 0 or re.search(rf"tcp:{HEADSET_PORT}\b", rev2 or ""):
            # retain ownership for cleanup on failure; never drop unremoved route.
            summary["blockedStage"] = "endpoint-route"
            summary["reason"] = (f"bootstrap reverse removal unverified "
                                 f"(rm={rcode} list={lcode}); retaining owned route, refusing media start")
            dump_summary(); return 2
        owned_ports = [p for p in owned_ports if not p.startswith("reverse:")]
        (out / "route-proof.txt").write_text(
            "Owned ADB reverse route removed before WebTransport media opened.\n")
        try:
            server.shutdown(); server.server_close()
        except OSError:
            pass
        server = None

        # ---- sealed sender, unchanged, 0 observer ----
        wt_url = f"https://{args.mac_ip}:{args.wt_port}/72b"
        env = {k: v for k, v in os.environ.items()
               if not k.startswith("Q72_DIAGNOSTIC_") and k != "Q72_GC_DIAGNOSTIC"}
        env["Q72_SCHED_BUNDLE"] = "0"
        env["Q72_PACER_BUNDLE"] = "0"
        env.pop("GODEBUG", None)
        sender_cmd = [str(binary), "--left", str(fix_l), "--right", str(fix_r),
                      "--expect-w", str(w), "--expect-h", str(h),
                      "--bench", "--bind", f"{args.mac_ip}:{args.wt_port}",
                      "--allow-origin", ORIGIN, "--allow-cidr", f"{args.quest_ip}/32",
                      "--cert", str(leaf), "--key", str(key), "--path", "/72b",
                      "--timeout-s", str(args.witness_secs + 25), "--wait-s", "30"]
        (out / "sender.cmd").write_text(" ".join(sender_cmd) + "\n")
        slog, sloge = open(out / "sender.stdout.log", "w"), open(out / "sender.stderr.log", "w")
        sender = subprocess.Popen(sender_cmd, stdout=slog, stderr=sloge, env=env,
                                  cwd=str(out))
        time.sleep(1.0)
        if sender.poll() is not None:
            sender_stderr = ""
            try:
                slog.flush(); sloge.flush()
                sender_stderr = (out / "sender.stderr.log").read_text()[-800:]
            except OSError:
                sender_stderr = ""
            summary["blockedStage"] = "endpoint-route"
            summary["senderStderr"] = sender_stderr
            summary["reason"] = (f"sealed sender exited early (code {sender.returncode}); "
                                 f"stderr: {sender_stderr[:400]}")
            dump_summary(); return 0

        # ---- fill fields + ONE trusted CDP click (real gesture, never grant) ----
        _, alive = cdp("witness")
        if not alive.get("ok"):
            summary["blockedStage"] = "layer-context"
            summary["reason"] = "owned page lost before XR trigger"
            dump_summary(); return 0
        # direct CDP evaluate for field fill (trusted page, no permission involved)
        fill_cmd = ["node", "--input-type=module", "-e", r"""
const [port, origin, marker, url, hash] = process.argv.slice(1);
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const tab = list.find((t) => { try { const u = new URL(t.url); return u.origin === new URL(origin).origin && u.searchParams.get('diag') === marker; } catch { return false; } });
if (!tab?.webSocketDebuggerUrl) { console.log(JSON.stringify({ok: false, status: 'no-owned-tab'})); process.exitCode = 2; }
else {
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((ok, bad) => { const tm = setTimeout(() => bad(Error('open timeout')), 8000); ws.addEventListener('open', () => { clearTimeout(tm); ok(); }, {once: true}); ws.addEventListener('error', () => { clearTimeout(tm); bad(Error('connect failed')); }, {once: true}); });
  const expr = `(() => { const u = ${JSON.stringify(url)}, hh = ${JSON.stringify(hash)}; const g = (id) => document.getElementById(id); if (!g('url') || !g('hash')) return {ok: false}; g('url').value = u; g('hash').value = hh; const os = g('os'); if (os) os.value = '0.07'; const mo = g('mode'); if (mo) { mo.value = 'xr'; } return {ok: true, mode: mo && mo.value}; })()`;
  const r = await new Promise((ok, bad) => { const tm = setTimeout(() => bad(Error('evaluate deadline')), 8000); ws.addEventListener('message', function h(e) { let m; try { m = JSON.parse(e.data); } catch { return; } if (m.id !== 7) return; clearTimeout(tm); ws.removeEventListener('message', h); m.error ? bad(Error(m.error.message)) : ok(m.result); }); ws.send(JSON.stringify({id: 7, method: 'Runtime.evaluate', params: {expression: expr, returnByValue: true}})); });
  console.log(JSON.stringify({ok: true, fill: r?.result?.value ?? null}));
  try { ws.close(); } catch {}
}
""", cdp_port, ORIGIN, marker, wt_url, pin]
        code, so, se = run(fill_cmd, timeout=30)
        try:
            fill = json.loads((so or "").strip().splitlines()[-1])
        except (ValueError, IndexError):
            fill = {"ok": False, "detail": (se or so or "")[:300]}
        if not (fill.get("ok") and (fill.get("fill") or {}).get("ok")):
            summary["blockedStage"] = "layer-context"
            summary["reason"] = f"owned viewer would not take XR fields: {fill}"
            dump_summary(); return 0
        code, click = cdp("click-start")
        if not click.get("ok"):
            summary["blockedStage"] = "layer-context"
            summary["reason"] = f"trusted click refused: {click.get('status')}: {click.get('detail', '')}"[:400]
            dump_summary(); return 0

        # ---- short bounded witness poll; first blocked stage wins ----
        t0 = time.time()
        polls = []
        blocked, reason = None, ""
        last_state = None
        while time.time() - t0 < args.witness_secs:
            time.sleep(1.0)
            _, wdoc = cdp("witness")
            st8 = wdoc.get("state") if wdoc.get("ok") else {"cdpError": wdoc}
            last_state = st8
            entry = {"t": round(time.time() - t0, 2), "state": st8}
            polls.append(entry)
            b, r = classify_witness(st8)
            if b in ("layer-context", "permission", "display", "optics",
                     "witness-complete"):
                blocked, reason = b, r
                break
        (out / "witness.jsonl").write_text("\n".join(
            json.dumps(stamp(dict(e))) for e in polls) + "\n")
        if blocked is None:
            # deadline: report deepest observed progress, never claim optics proof
            last_hook = (last_state or {}).get("hook") or {}
            log = str((last_state or {}).get("logTail", ""))
            if isinstance(last_hook, dict) and last_hook.get("xrSessionStarted") is True:
                blocked, reason = "optics", ("witness window elapsed after native session start "
                                             f"(xrFrames={last_hook.get('xrFrames', 0)} "
                                             f"paired={last_hook.get('paired', 0)}); "
                                             "coordinator observes headset")
            elif (isinstance(last_hook, dict) and last_hook.get("running") is True
                    and last_hook.get("mode") == "xr"):
                blocked, reason = "permission", ("witness window elapsed with XR viewer running "
                                                 "but no native session; platform grant pending, "
                                                 "coordinator observes headset")
            elif re.search(r"started xr|xr session|projection|frame", log.lower()):
                blocked, reason = "optics", ("witness window elapsed with XR signs but no "
                                             "optics verdict; coordinator observes headset")
            elif re.search(r"permission|notallowed|dismissed|not-supportederror|notsupportederror",
                             log.lower()):
                blocked, reason = "permission", (log.strip().splitlines()[-1][:300] if log.strip()
                                                 else "witness elapsed at permission gate")
            else:
                blocked, reason = "display", (log.strip().splitlines()[-1][:300] if log.strip()
                                              else "witness elapsed with no XR start signal")
        summary["blockedStage"] = blocked
        summary["reason"] = reason[:500]
        summary["witnessReason"] = reason[:500]
        summary["stages"]["witness"] = {"polls": len(polls), "witnessSecs": args.witness_secs,
                                        "serverUrl": wt_url,
                                        "witnessReason": reason[:500]}
        summary["witnessComplete"] = (blocked == "witness-complete")
        dump_summary()
        return 0
    finally:
        # ---- cleanup: only owned tab / PIDs / ports ----
        clean = []
        try:
            if sender is not None and sender.poll() is None:
                try:
                    sender.send_signal(signal.SIGINT)
                    sender.wait(timeout=10)
                except (OSError, subprocess.TimeoutExpired):
                    try:
                        sender.kill()
                    except OSError:
                        pass
                clean.append({"sender": f"stopped pid={sender.pid} rc={sender.returncode}"})
        except OSError as e:
            clean.append({"sender": f"cleanup-error {e}"})
        for f in ("slog", "sloge"):
            try:
                locals()[f].close()
            except (KeyError, OSError):
                pass
        try:
            if "cdp_port" in locals() and "marker" in locals() and cdp_port and marker:
                run(["node", str(out / "cdp-track2a.mjs"), cdp_port, ORIGIN, marker,
                     "close-owned", "{}"], timeout=20)
                clean.append({"ownedTab": "close requested on marker-owned tab only"})
        except OSError as e:
            clean.append({"ownedTab": f"cleanup-error {e}"})
        try:
            # only ports this invocation recorded as acquired; never remove unowned routes.
            if f"forward:tcp:{cdp_port}" in owned_ports if "cdp_port" in locals() else False:
                adb("forward", "--remove", f"tcp:{cdp_port}", timeout=10)
                clean.append({"forward": f"removed owned tcp:{cdp_port}"})
            if f"reverse:tcp:{HEADSET_PORT}" in owned_ports:
                adb("reverse", "--remove", f"tcp:{HEADSET_PORT}", timeout=10)
                clean.append({"reverse": f"removed owned tcp:{HEADSET_PORT}"})
        except OSError:
            pass
        try:
            if server is not None:
                server.shutdown(); server.server_close()
        except OSError:
            pass
        if "key" in locals():
            try:
                key.unlink(missing_ok=True)
                clean.append({"privateKey": "removed owned ephemeral TLS key"})
            except OSError as err:
                clean.append({"privateKey": f"cleanup-error {err}"})
        try:
            (out / "cleanup.jsonl").write_text("\n".join(
                json.dumps(stamp(dict(c))) for c in clean) + ("\n" if clean else ""))
        except OSError:
            pass
        try:
            if "lock_fh" in locals():
                try:
                    lock_fh.close()
                except OSError:
                    pass
        except NameError:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
