#!/usr/bin/env python3
"""run-wgpu-cap.py — PRIVATE coordinator launcher (coordinator-run only; no offline use).

Minimal plain capability run reusing the sealed ward-60612 scope:
  - approved origin http://127.0.0.1:60612 (direct HTTP loopback via USB reverse ONLY for bootstrap)
  - device offhead state restore (prox_close -> automation_disable)
  - owned CDP forward mapped to the bootstrap tab, Fetch-served page
  - route pin informational check (Quest WiFi 5220MHz note kept; non-fatal here: no media)

Unlike run-ward-ladder.py there is deliberately NO producer, NO WT cert/pin,
NO viewer staging/patches, NO lane viewer edits: the single staged file is
<this webgpu-xr-cap>/xr-wgpu-cap.html served as /index.html?diag=<marker>.

Usage (coordinator on hardware only; DO NOT run from this staging shell):
  python3 run-wgpu-cap.py <laneDir> <outDir> [--dwell 15] [--synthetic-ext]

  <laneDir> is used READ-ONLY for the device-busy guard: if <laneDir>/GO_GPU
  exists, another guarded run owns the device and this launcher refuses to
  start (protection, no override flag). No files are written into laneDir.
  <outDir> receives command.json + result.json (+ cdp stdout log).

Flow: route note -> Boot server -> prox_close -> adb reverse 60614+60612 ->
forward CDP -> node wgpu-cap-60612-cdp.mjs -> cleanup reverses/forwards +
prox automation_disable + server shutdown. Sealed ward code untouched.
"""
import json
import shutil
import subprocess
import sys
import tempfile
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
PAGE = HERE / "xr-wgpu-cap.html"
CDP = HERE / "wgpu-cap-60612-cdp.mjs"
ORIGIN = "http://127.0.0.1:60612"


def run_cmd(a, timeout=12):
    r = subprocess.run(a, capture_output=True, text=True, timeout=timeout)
    return dict(rc=r.returncode, out=r.stdout.strip(), err=r.stderr.strip())


def adb(*a):
    return run_cmd(["adb", *a], 20)


def prox(a):
    return adb("shell", "am", "broadcast", "-a", "com.oculus.vrpowermanager." + a)


def main():
    if len(sys.argv) < 3:
        print("usage: run-wgpu-cap.py <laneDir> <outDir> [--dwell 15] [--synthetic-ext]", file=sys.stderr)
        return 3
    lane, out = Path(sys.argv[1]), Path(sys.argv[2])
    dwell = 15.0
    synth = False
    for i, a in enumerate(sys.argv[3:]):
        if a.startswith("--dwell="):
            dwell = float(a.split("=", 1)[1])
        elif a == "--dwell" and i + 4 < len(sys.argv):
            dwell = float(sys.argv[3 + i + 1])
        elif a == "--synthetic-ext":
            synth = True
    assert PAGE.is_file() and CDP.is_file(), "staged page/cdp missing"
    assert 5 <= dwell <= 60, "dwell 5..60"
    if (lane / "GO_GPU").exists():
        print(json.dumps(dict(error="device-busy: GO_GPU held in laneDir; refusing concurrent XR run")))
        return 2
    out.mkdir(parents=True, exist_ok=True)
    marker = f"wgpu-cap-{int(time.time())}"
    fwd = None
    r14 = r12 = False
    enabled = False
    server = None
    tmp = None
    m = dict(marker=marker, origin=ORIGIN, provisionalDiagnostic=True,
             scope="plain off-head XRGPUBinding capability, no media")
    try:
        # Route note (informational here; no media path to gate on).
        try:
            m["route"] = adb("shell", "ip", "route", "get", "192.168.2.1")
            m["wifi"] = adb("shell", "cmd", "wifi", "status")
        except Exception as e:
            m["routeNote"] = f"route check unreadable (non-fatal, no media): {e}"
        body = PAGE.read_bytes()

        class Boot(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                # Actual HTTP loopback delivery (Fetch mapper in the CDP
                # driver is inert without Fetch.enable — same as the proven
                # ward driver; see GAPS.txt). Serve both boot + page here.
                if self.path == "/boot.html?diag=" + marker:
                    self.send_response(200)
                    self.send_header("Content-Type", "text/html")
                    self.end_headers()
                    self.wfile.write(b"<!doctype html><title>cap bootstrap</title>")
                    return
                if self.path.split("?", 1)[0] == "/index.html":
                    self.send_response(200)
                    self.send_header("Content-Type", "text/html")
                    self.send_header("Permissions-Policy", "xr-spatial-tracking=(self)")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                self.send_error(404)

        server = ThreadingHTTPServer(("127.0.0.1", 0), Boot)
        import threading
        threading.Thread(target=server.serve_forever, daemon=True).start()
        m["enable"] = prox("prox_close")
        enabled = True
        adb("shell", "input", "keyevent", "KEYCODE_WAKEUP")
        v = adb("reverse", "--no-rebind", "tcp:60614", "tcp:" + str(server.server_port))
        if v["rc"]:
            raise RuntimeError("reverse 60614 failed: " + v["err"])
        r14 = True
        v = adb("reverse", "--no-rebind", "tcp:60612", "tcp:" + str(server.server_port))
        if v["rc"]:
            raise RuntimeError("reverse 60612 failed: " + v["err"])
        r12 = True
        v = adb("forward", "tcp:0", "localabstract:chrome_devtools_remote")
        if v["rc"] or not v["out"].isdigit():
            raise RuntimeError("owned CDP map failed")
        fwd = v["out"]
        boot = "http://127.0.0.1:60614/boot.html?diag=" + marker
        m["launch"] = adb("shell", "am", "start", "-W", "-a",
                          "android.intent.action.VIEW", "-d", "'" + boot + "'",
                          "-p", "com.oculus.browser")
        if m["launch"]["rc"]:
            raise RuntimeError("owned bootstrap activity launch failed")

        url = ORIGIN + "/index.html?diag=" + marker + ("&syntheticExt=1" if synth else "")
        # Overlay the single page as index.html for the Fetch mapper via a staging root.
        tmp = Path(tempfile.mkdtemp(prefix="wgpu-cap-"))
        (tmp / "index.html").write_bytes(body)
        (out / "command.json").write_text(json.dumps(
            dict(cdp=["node", str(CDP), fwd, str(tmp), url, boot, str(dwell)],
                  url=url, boot=boot, dwellSec=dwell, syntheticExt=synth), indent=2) + "\n")
        v = subprocess.run(["node", str(CDP), fwd, str(tmp), url, boot, str(dwell)],
                           capture_output=True, text=True, timeout=int(dwell + 90))
        m["cdpRc"] = v.returncode
        m["cdpStderrTail"] = v.stderr[-2000:]
        if not v.stdout.strip():
            raise RuntimeError("cap CDP produced no output: " + v.stderr[-500:])
        m.update(json.loads(v.stdout.strip().splitlines()[-1]))
    except Exception as e:
        m["error"] = str(e)
    finally:
        if tmp is not None:
            shutil.rmtree(tmp, ignore_errors=True)
        if fwd:
            m["removeForward"] = adb("forward", "--remove", "tcp:" + fwd)
        for tag, flag in (("removeReverse60612", r12), ("removeReverse", r14)):
            if flag:
                try:
                    cur = adb("reverse", "--list")["out"]
                    port = "tcp:60612" if "60612" in tag else "tcp:60614"
                    if port in cur.split():
                        m[tag] = adb("reverse", "--remove", port)
                except Exception as e:
                    m[tag + "Error"] = str(e)
        if enabled:
            m["restore"] = prox("automation_disable")
        if server:
            server.shutdown()
            server.server_close()
        (out / "result.json").write_text(json.dumps(m, indent=2) + "\n")
    print(str(out / "result.json"))


main()
