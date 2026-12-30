#!/usr/bin/env python3
"""Loopback-only motion service: GET /health, POST /generate.

Run with the motion-service venv (site-local, models outside the repo):
    ~/.openclinxr-tools/motion-service/venv/bin/python \\
        tools/openclinxr/motion-service/server.py --port 18796
--stub runs a deterministic pattern generator without loading the models
(used by tests). Non-loopback hosts are refused at startup.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))

from engine import KimodoGenerator, MotionEngine, StubGenerator  # noqa: E402

LOOPBACK = {"127.0.0.1", "localhost", "::1"}


def _is_loopback(url: str) -> bool:
    try:
        return urlsplit(url).hostname in LOOPBACK
    except ValueError:
        return False


def refused_request(headers) -> str | None:
    """Why a request is refused. A website open in this machine's browser can reach
    127.0.0.1 too: its Origin, or a Host name it points here, gives it away."""
    host, origin = headers.get("Host"), headers.get("Origin")
    if host is not None and (set("@/?#") & set(host) or not _is_loopback(f"//{host}")):
        return "this service answers requests to localhost only"
    if headers.get("Sec-Fetch-Site") == "cross-site" or (origin is not None and not _is_loopback(origin)):
        return "this service answers pages opened from localhost only"
    return None


def make_handler(engine: MotionEngine):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            return

        def _send_json(self, code: int, obj: dict):
            raw = json.dumps(obj, separators=(",", ":"), sort_keys=True).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def _refuse(self) -> bool:
            reason = refused_request(self.headers)
            if reason is not None:
                self._send_json(403, {"ok": False, "status": "error", "error": reason})
            return reason is not None

        def do_GET(self):
            if self._refuse():
                return
            if self.path.split("?", 1)[0] == "/health":
                self._send_json(200 if engine.health()["ok"] else 503, engine.health())
                return
            self._send_json(404, {"ok": False, "error": "not found"})

        def do_POST(self):
            if self._refuse():
                return
            if self.path.split("?", 1)[0] != "/generate":
                self._send_json(404, {"ok": False, "error": "not found"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length <= 0 or length > 2_000_000:
                    raise ValueError("invalid content length")
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                if not isinstance(body, dict):
                    raise ValueError("body must be a JSON object")
                deadline_ms = body.get("deadline_ms")
                job = engine.submit(body, deadline_ms=float(deadline_ms) if deadline_ms else None)
                wait_s = None
                if deadline_ms:
                    wait_s = max(0.05, float(deadline_ms) / 1000.0 + 0.25)
                if job.event.wait(timeout=wait_s):
                    result = job.result or {"ok": False, "status": "late"}
                else:
                    result = {"ok": False, "status": "late", "reason": "deadline passed while waiting"}
                    if body.get("fallback"):
                        clip = engine.fallback_for(body, result)
                        if clip is not None:
                            result = clip
                self._send_json(200, result)
            except Exception as exc:  # keep the wire shape stable for callers
                self._send_json(400, {"ok": False, "status": "error", "error": str(exc)})

    return Handler


def main() -> None:
    parser = argparse.ArgumentParser(description="Local motion service (loopback only)")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=int(os.environ.get("MOTION_PORT", "18796")))
    parser.add_argument(
        "--models-dir",
        default=os.environ.get("KIMODO_MODELS_DIR", str(Path.home() / ".openclinxr-tools/motion-service/models")),
    )
    parser.add_argument("--precision", default="bf16", choices=["bf16", "fp16", "fp32"])
    parser.add_argument("--steps", type=int, default=15)
    parser.add_argument("--cache-max", type=int, default=32)
    parser.add_argument("--fallback-dir", default=os.environ.get("MOTION_FALLBACK_DIR", ""))
    parser.add_argument("--stub", action="store_true", help="pattern generator, no models")
    parser.add_argument(
        "--no-warmup",
        action="store_true",
        help="skip the warmup + test generation at load (first clip may be slower)",
    )
    args = parser.parse_args()
    if args.host not in LOOPBACK:
        raise SystemExit(f"refusing non-loopback host {args.host!r}")
    if args.stub:
        generator = StubGenerator()
        generator.ready = True  # type: ignore[attr-defined]
    else:
        from generators import clamp_steps

        generator = KimodoGenerator(args.models_dir, precision=args.precision, steps=clamp_steps(args.steps))
        print(f"[motion-service] loading Kimodo-SOMA-RP-v1.2 + Qwen3 adapter ({args.precision})...", flush=True)
        t0 = time.perf_counter()
        generator.load(warmup=not args.no_warmup)
        print(f"[motion-service] ready in {time.perf_counter() - t0:.2f}s", flush=True)
    engine = MotionEngine(
        generator,
        cache_max=args.cache_max,
        fallback_dir=args.fallback_dir or None,
    )
    server = ThreadingHTTPServer((args.host, args.port), make_handler(engine))
    print(f"[motion-service] http://{args.host}:{args.port} (loopback only)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
