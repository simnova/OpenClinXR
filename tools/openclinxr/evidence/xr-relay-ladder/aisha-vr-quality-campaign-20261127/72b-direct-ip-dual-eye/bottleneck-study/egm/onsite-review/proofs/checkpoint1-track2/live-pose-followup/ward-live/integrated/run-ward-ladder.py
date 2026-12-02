#!/usr/bin/env python3
"""Ward offhead ladder batch runner (coordinator-run only; no offline use).

Adapts proven run-live-60612.py rig: direct HTTP loopback 60612 via USB
reverse ONLY for bootstrap, pinned WT 192.168.2.1:4433 over 5220MHz, viewer
control reuse, strict GL (drawErrors fail the rung, no silent fallback),
device offhead state restore (prox_close -> automation_disable).

Ladder: target rates 20->45->60->72->90 Hz, fixed 1792 square per eye
(raster=1), wide frustum 2 (+17%H/+12%V), yaw cycle 0,1,-1,4,-4 every
yaw-period seconds. One rung per rate; each rung is independent:
  - infra failure with no useful data stops the batch (route/gpu-lock/
    producer-missing with zero useful rungs so far),
  - pacing/coverage failures are scored later by join-ward-ladder.py and
    NEVER stop the remaining rungs (unless protection/budget trips:
    batch-max-sec exceeded).

Producer is owned by the producer worker: this script only executes
  <followup>/ward-live/producer/launch.sh
with the SAME CLI contract as pose-producer (cert/key/gpu-gate/lane-dir/
bind/origin/pairs/raster/bitrate/yaw-cycle/yaw-period/frustum/rate/
max-sec/jsonl). Repeated arm is allowed: each rung takes its own GO_GPU
marker and re-issues prox_close.

Outputs: <followup>/ward-ladder-<ts>/rung-<rate>/ with command.json,
producer.jsonl, result.json, sender logs; batch.json at batch root.
This file performs NO measurement itself; the coordinator runs it on
hardware and scores with join-ward-ladder.py.
"""
from pathlib import Path
import sys
import time
import json
import math
import tempfile
import subprocess
import threading
import fcntl
import hashlib
import signal
import os
import shutil
import re
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

HARNESS = Path(__file__).resolve().parent


def parse_args(argv):
    fu, lane = (Path(v).resolve() for v in argv[1:3])
    opt = {
        "rates": [20, 45, 60, 72, 90],
        "dwell": 35.0,
        "yaw_period": 5.0,
        "pairs_max": 4200,
        "batch_max_sec": 1500.0,
        "bitrate": 25,
    }
    i = 3
    while i < len(argv):
        a = argv[i]
        if a == "--rates" and i + 1 < len(argv):
            opt["rates"] = [int(x) for x in argv[i + 1].split(",") if x.strip()]
            i += 2
        elif a == "--dwell" and i + 1 < len(argv):
            opt["dwell"] = float(argv[i + 1]); i += 2
        elif a == "--yaw-period" and i + 1 < len(argv):
            opt["yaw_period"] = float(argv[i + 1]); i += 2
        elif a == "--pairs-max" and i + 1 < len(argv):
            opt["pairs_max"] = int(argv[i + 1]); i += 2
        elif a == "--batch-max-sec" and i + 1 < len(argv):
            opt["batch_max_sec"] = float(argv[i + 1]); i += 2
        elif a == "--bitrate" and i + 1 < len(argv):
            opt["bitrate"] = int(argv[i + 1]); i += 2
        else:
            raise SystemExit(f"unknown arg {a}")
    assert opt["rates"] and all(1 <= r <= 90 for r in opt["rates"]), "rates 1..90"
    assert 15 <= opt["dwell"] <= 300, "dwell 15..300"
    assert opt["yaw_period"] in (4.0, 5.0), "yaw-period 4 or 5"
    return fu, lane, opt


FU, LANE, OPT = parse_args(sys.argv)
CKPT = FU.parent
CKPT_PATCHES = [
    CKPT / "viewer.patch",
    CKPT / "projection-followup" / "projection-integrated.patch",
    FU / "live-viewer.patch",
    HARNESS / "ward-live.patch",
]
ROOT_PATCH = CKPT / "projection-followup" / "reprojection-math.patch"
if os.environ.get("Q72_WARD_DIAGNOSTIC_PATCH"):
    CKPT_PATCHES.extend(Path(item) for item in os.environ["Q72_WARD_DIAGNOSTIC_PATCH"].split(os.pathsep) if item)
VIEWER_FILES = ("index.html", "q72-viewer.mjs", "q72-wire.mjs",
                "q72-reproject.mjs", "q72-wgpu-live-probe.mjs")
LAUNCH = Path(os.environ["Q72_WARD_DIAGNOSTIC_LAUNCH"]) if os.environ.get("Q72_WARD_DIAGNOSTIC_LAUNCH") else FU / "ward-live" / "producer" / "launch.sh"
OUTPUT = Path(os.environ["Q72_WARD_DIAGNOSTIC_OUTPUT"]) if os.environ.get("Q72_WARD_DIAGNOSTIC_OUTPUT") else FU
CDP = HARNESS / "ward-60612-cdp.mjs"

YAW_CYCLE = "0,1,-1,4,-4"
RASTER = 1
FRUSTUM = 2  # wide +17%H/+12%V (proven: stock frustum rejects yawed pairs)
BIND = "192.168.2.1:4433"
ORIGIN = "http://127.0.0.1:60612"

STOP_INFRA = ("route", "gpu-lock", "producer-missing", "ward-not-ready", "producer-early-exit", "viewer-stage", "cdp", "no-xr")

# Offline config validation first (no device use): every rung must cover a
# full yaw cycle (5 phases) plus warmup margin inside pairs_max.
for _r in OPT["rates"]:
    _need = _r * (OPT["yaw_period"] * 5 + 5)
    assert _need <= OPT["pairs_max"], (
        f"rate {_r}: need >= {math.ceil(_need)} pairs for a full yaw cycle; "
        f"raise --pairs-max (now {OPT['pairs_max']}) or shorten --yaw-period")


def run_cmd(a, timeout=12):
    r = subprocess.run(a, capture_output=True, text=True, timeout=timeout)
    return dict(rc=r.returncode, out=r.stdout.strip(), err=r.stderr.strip())


def adb(*a):
    return run_cmd(["adb", *a], 20)


def prox(a):
    return adb("shell", "am", "broadcast", "-a", "com.oculus.vrpowermanager." + a)


def pairs_for(rate):
    # Source must outlast dwell + startup/handshake margin; clamp to cap.
    return min(OPT["pairs_max"], math.ceil(rate * (OPT["dwell"] + 8)))


def rung_dirs(batch, rate):
    out = batch / f"rung-{rate:03d}"
    out.mkdir(parents=True, exist_ok=False)
    return out


def run_rung(rate, batch, marker, batch_t0):
    out = rung_dirs(batch, rate)
    pairs = pairs_for(rate)
    max_sec = OPT["dwell"] + 65
    m = dict(batch=str(batch.name), rungHz=rate, id=marker, arm="wide",
             origin=ORIGIN, provisionalDiagnostic=True,
             transportQualification="PENDING_DEDICATED_LINK",
             config=dict(raster=RASTER, frustum=FRUSTUM, yawCycle=YAW_CYCLE,
                         yawPeriodSec=OPT["yaw_period"], bitrateMbps=OPT["bitrate"],
                         pairs=pairs, maxSec=max_sec, dwellSec=OPT["dwell"]))
    m["config"].update(
        pairTimeoutMs=int(os.environ.get("Q72_WARD_PAIR_TIMEOUT_MS", "30")),
        captureRequested=os.environ.get("Q72_WARD_CAPTURE", "canvas2d"),
        vtByteWindowLimit=int(os.environ.get("Q72_WARD_VT_LIMIT_BYTES", "0")) or None,
    )
    fwd = None
    reverse = reverse60612 = False
    enabled = False
    sender = None
    server = None
    gate_owned = False
    fail_stage = None
    try:
        if not LAUNCH.is_file():
            fail_stage = "producer-missing"
            raise RuntimeError(f"producer launch.sh missing: {LAUNCH}")
        if not os.access(LAUNCH, os.X_OK):
            fail_stage = "producer-missing"
            raise RuntimeError(f"producer launch.sh not executable: {LAUNCH}")
        # Route pin first: no useful data is possible off the 5220MHz link.
        try:
            route = adb("shell", "ip", "route", "get", "192.168.2.1")
            wifi = adb("shell", "cmd", "wifi", "status")
            assert re.search(r"\bdev wlan0\b.*\bsrc 192\.168\.2\.4\b", route["out"]) and \
                re.search(r"Frequency:\s*5220MHz", wifi["out"])
        except Exception as e:
            fail_stage = "route"
            raise RuntimeError(f"route pin failed: {e}")
        m["route"] = dict(quest="192.168.2.4", mac="192.168.2.1", frequencyMHz=5220)
        gate = LANE / "GO_GPU"
        try:
            with gate.open("x") as f:
                f.write(marker + " " + str(time.time()) + "\n")
            gate_owned = True
        except Exception as e:
            fail_stage = "arm"
            raise RuntimeError(f"GO_GPU gate not acquired (repeated arm refused?): {e}")
        # Viewer staging: lane files + proven patch chain + ward ladder tap.
        try:
            tmp = Path(tempfile.mkdtemp(prefix="ward-ladder-viewer-"))
            (tmp / "viewer").mkdir()
            for n in VIEWER_FILES:
                shutil.copyfile(LANE / "viewer" / n, tmp / "viewer" / n)
            for p in CKPT_PATCHES:
                subprocess.run(["patch", "--batch", "-s", "-p1", "-i", str(p)],
                               cwd=tmp / "viewer", check=True, timeout=10)
            subprocess.run(["patch", "--batch", "-s", "-p1", "-i", str(ROOT_PATCH)],
                           cwd=tmp, check=True, timeout=10)
            subprocess.run(["node", "--check", str(tmp / "viewer" / "q72-viewer.mjs")],
                           check=True, timeout=10)
        except Exception as e:
            fail_stage = "viewer-stage"
            raise RuntimeError(f"viewer stage/patch failed: {e}")
        leaf, key = tmp / "leaf.pem", tmp / "key.pem"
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
                    body = (tmp / "viewer" / asset).read_bytes()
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
        m["enable"] = prox("prox_close")  # repeated arm allowed; recorded
        adb("shell", "input", "keyevent", "KEYCODE_WAKEUP")
        try:
            v = adb("reverse", "--no-rebind", "tcp:60614",
                    "tcp:" + str(server.server_port))
            if v["rc"]:
                raise RuntimeError(v["err"])
            reverse = True
            v = adb("reverse", "--no-rebind", "tcp:60612",
                    "tcp:" + str(server.server_port))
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
        url = ORIGIN + "/index.html?diag=" + marker + "&outputBt709=1&livePoseProof=1"
        if os.environ.get("Q72_WARD_RX_QUEUE2") == "1":
            url += "&rxQueue2=1"
        if os.environ.get("Q72_WARD_RX_QUEUE3") == "1":
            url += "&rxQueue3=1"
        if os.environ.get("Q72_WARD_RX_AGE24") == "1":
            url += "&rxAge24=1"
        if os.environ.get("Q72_WARD_RX_AGE40") == "1":
            url += "&rxAge40=1"
        if os.environ.get("Q72_WARD_RX_AGE30") == "1":
            url += "&rxAge30=1"
        if os.environ.get("Q72_WARD_RX_MATCH") == "1":
            url += "&rxMatch=1"
        if os.environ.get("Q72_WARD_RX_FAST_INDEX") == "1":
            url += "&fastSubmitIndex=1"
        env = {a: b for a, b in os.environ.items()
               if a not in ("BOTHY_BOARD_PAT", "GODEBUG", "Q72_GC_DIAGNOSTIC",
                            "QLOGDIR") and not a.startswith("Q72_DIAGNOSTIC_")}
        env.update(Q72_PACER_BUNDLE="0", Q72_SCHED_BUNDLE="0")
        env.update(Q72B_LANE_DIR=str(LANE), CGO72B_ALLOW_NONLOOPBACK="1",
                   CGO72B_ALLOW_CIDR="192.168.2.1/32")
        # Producer CLI contract mirrors pose-producer (producer worker owns
        # the binary behind launch.sh; same flags, wide frustum pinned).
        cmd = [str(LAUNCH), "--cert", str(leaf), "--key", str(key),
               "--gpu-gate", marker, "--lane-dir", str(LANE),
               "--bind", BIND, "--origin", ORIGIN,
               "--pairs", str(pairs), "--raster", str(RASTER),
               "--bitrate-mbps", str(OPT["bitrate"]),
               "--yaw-cycle", YAW_CYCLE,
               "--yaw-period-sec", str(OPT["yaw_period"]),
               "--frustum", str(FRUSTUM), "--rate", str(rate),
               "--max-sec", str(max_sec),
               "--jsonl", str(out / "producer.jsonl")]
        (out / "command.json").write_text(json.dumps(cmd, indent=2) + "\n")
        try:
            with (out / "sender.stdout.log").open("w") as stdout, \
                 (out / "sender.stderr.log").open("w") as stderr:
                sender = subprocess.Popen(cmd, stdout=stdout, stderr=stderr,
                                          env=env)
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
                v = run_cmd(["node", str(CDP), fwd, str(tmp / "viewer"), url,
                             boot, "https://" + BIND + "/72b", pin,
                             str(OPT["dwell"])], timeout=int(OPT["dwell"] + 90))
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
        # Strict XR + GL: resolved session, counters present, zero draw errors.
        if m.get("requestStatus") != "resolved":
            fail_stage = "no-xr"
            raise RuntimeError(f"XR session not resolved: {m.get('requestStatus')}")
        fh = m.get("finalHook") or {}
        if (m.get("liveDetails") or {}).get("xrMode") != "xr":
            fail_stage = "no-xr"
            raise RuntimeError("no verified XR session (mode/xrSessionStarted)")
        if int(fh.get("drawErrors") or 0) != 0:
            fail_stage = "gl-draw"
            raise RuntimeError(f"GL draw errors: {fh.get('drawErrorFirst')}")
    except Exception as e:
        m["error"] = str(e)
    finally:
        if sender and sender.poll() is None:
            sender.send_signal(signal.SIGINT)
            try:
                sender.wait(timeout=8)
            except subprocess.TimeoutExpired:
                sender.terminate()
                try:
                    sender.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    sender.kill()
        if sender and sender.returncode not in (None, 0, -signal.SIGINT):
            m["senderRc"] = sender.returncode
        if fwd:
            m["removeForward"] = adb("forward", "--remove", "tcp:" + fwd)
        if reverse60612:
            try:
                if "tcp:60612" in adb("reverse", "--list")["out"].split():
                    m["removeReverse60612"] = adb("reverse", "--remove", "tcp:60612")
            except Exception as e:
                m["removeReverse60612Error"] = str(e)
        if reverse:
            m["removeReverse"] = adb("reverse", "--remove", "tcp:60614")
        if enabled:
            m["restore"] = prox("automation_disable")
        if server:
            server.shutdown()
            server.server_close()
        if gate_owned and gate.exists():
            try:
                if gate.read_text().startswith(marker + " "):
                    gate.unlink()
            except Exception as e:
                m["gateCleanupError"] = str(e)
        shutil.rmtree(tmp, ignore_errors=True)
        if fail_stage:
            m["failStage"] = fail_stage
        useful = bool(not m.get("error") and (m.get("liveDetails") or {}).get("receipts")
                      and m.get("closed"))
        m["usefulData"] = useful
        (out / "result.json").write_text(json.dumps(m, indent=2) + "\n")
    return out, m


def main():
    t0 = time.time()
    batch = OUTPUT / ("ward-ladder-" + str(int(t0)))
    batch.mkdir(parents=True, exist_ok=False)
    lock = (LANE.parent / ".gpu.lock").open("a+")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        print(json.dumps(dict(batch=str(batch), error="gpu-lock-held",
                               note="another guarded run owns the GPU lock; "
                                    "not starting (protection)")))
        return 2
    summary = dict(batch=batch.name, followup=str(FU), lane=str(LANE),
                   config=dict(rates=OPT["rates"], dwellSec=OPT["dwell"],
                               yawCycle=YAW_CYCLE,
                               yawPeriodSec=OPT["yaw_period"],
                               raster=RASTER, frustum=FRUSTUM,
                               bitrateMbps=OPT["bitrate"],
                               bind=BIND, origin=ORIGIN),
                   rungs=[], stopReason=None)
    try:
        for rate in OPT["rates"]:
            if time.time() - t0 > OPT["batch_max_sec"]:
                summary["stopReason"] = "budget"
                break
            marker = f"ward-ladder-{rate}hz-{int(time.time())}"
            try:
                out, m = run_rung(rate, batch, marker, t0)
            except Exception as e:  # runner bug guard: never kill the batch
                out = batch / f"rung-{rate:03d}"
                out.mkdir(parents=True, exist_ok=True)
                m = dict(rungHz=rate, id=marker, failStage="runner-bug",
                         error=str(e), usefulData=False)
                (out / "result.json").write_text(json.dumps(m, indent=2) + "\n")
            summary["rungs"].append(dict(rate=rate, dir=out.name,
                                         failStage=m.get("failStage"),
                                         error=m.get("error"),
                                         usefulData=m.get("usefulData")))
            if m.get("failStage") in STOP_INFRA and \
                    not any(r["usefulData"] for r in summary["rungs"]):
                summary["stopReason"] = f"infra-no-data:{m.get('failStage')}"
                break
    finally:
        summary["elapsedSec"] = round(time.time() - t0, 1)
        (batch / "batch.json").write_text(json.dumps(summary, indent=2) + "\n")
        lock.close()
    print(str(batch))


main()