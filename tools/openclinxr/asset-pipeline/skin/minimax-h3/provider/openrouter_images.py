"""OpenRouter Image API client for MiniMax H3 (stdlib only; design step 4, Records).

POST https://openrouter.ai/api/v1/images (accessed 2026-11-19). The key is read from
OPENROUTER_API_KEY at call time and never written anywhere: call records hold the body
with every reference replaced by its sha256, and no header.

Transports:
  LiveTransport     urllib; raises when MINIMAX_SKIN_REPLAY=1.
  FixtureTransport  answers from recorded (status, body) pairs; used by tests and replay.
"""
from __future__ import annotations

import base64
import copy
import json
import os
import re
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

from lib import skinlib as L

ENDPOINT = "https://openrouter.ai/api/v1/images"
MODEL = "minimax/minimax-h3-image"
ASPECTS = ("1:1", "1:2", "1:3", "2:1", "2:3", "3:1", "2.35:1", "3:2", "3:4", "4:3", "4:5", "5:2",
           "5:4", "5:7", "7:5", "9:16", "16:9", "9:19.5", "19.5:9", "9:20", "20:9", "9:21", "21:9")
REFUSAL_RE = re.compile(r"moderat|policy|safety|sensitive|inappropriate|1026|1027", re.IGNORECASE)
RETRY_STATUS = (429, 502)
RETRY_WAIT_S = 5.0
USD_PER_OUTPUT_TOKEN = 3.80e-6
USD_PER_INPUT_TOKEN = 1.83e-6   # measured 2026-11-20: usage.cost_details / prompt_tokens
TOKENS_PER_REFERENCE = 8000     # measured 2026-11-20 round 1: per 2048-px reference, billed per OUTPUT image


class ReplayForbidsNetwork(RuntimeError):
    pass


def nearest_aspect(w: int, h: int) -> str:
    r = w / h

    def val(a: str) -> float:
        x, y = a.split(":")
        return float(x) / float(y)

    import math
    return min(ASPECTS, key=lambda a: (abs(math.log(val(a) / r)), a))


def image_tokens(w: int, h: int) -> int:
    """Billed completion tokens per output image: pixels / 256 (measured 2026-11-20,
    832 x 1248 -> 4056)."""
    return (w * h) // 256


def data_url(png_bytes: bytes) -> str:
    return "data:image/png;base64," + base64.b64encode(png_bytes).decode()


def build_request(prompt: str, refs: list[bytes], *, n: int, resolution: str, aspect: str,
                  disable_prompt_enhanced: bool = False) -> dict:
    if not 1 <= n <= 10:
        raise ValueError("n must be 1..10")
    if len(refs) > 16:
        raise ValueError("at most 16 references")
    if aspect not in ASPECTS:
        raise ValueError(f"aspect {aspect} not in the OpenRouter enum")
    body = {"model": MODEL, "prompt": prompt, "n": n, "resolution": resolution,
            "aspect_ratio": aspect, "output_format": "png"}
    if refs:
        body["input_references"] = [{"type": "image_url", "image_url": {"url": data_url(r)}} for r in refs]
    # Round 3 change 9: exclude providers that train on inputs.
    body["provider"] = {"data_collection": "deny"}
    if disable_prompt_enhanced:
        body["provider"]["options"] = {"minimax": {"disable_prompt_enhanced": True}}
    return body


def redact(body: dict) -> dict:
    """Request as recorded: references replaced by sha256 of their decoded bytes."""
    b = copy.deepcopy(body)
    for ref in b.get("input_references", []):
        url = ref["image_url"]["url"]
        if url.startswith("data:"):
            raw = base64.b64decode(url.split(",", 1)[1])
            ref["image_url"]["url"] = "sha256:" + L.sha256_bytes(raw)
    return b


def request_sha(body: dict) -> str:
    return L.sha256_bytes(json.dumps(redact(body), sort_keys=True).encode())


@dataclass
class Response:
    status: int
    body: bytes


class LiveTransport:
    def __init__(self, timeout_s: float = 600.0):
        self.timeout_s = timeout_s

    def post(self, body: dict) -> Response:
        if os.environ.get("MINIMAX_SKIN_REPLAY") == "1":
            raise ReplayForbidsNetwork("MINIMAX_SKIN_REPLAY=1: the live transport is disabled")
        key = os.environ.get("OPENROUTER_API_KEY")
        if not key:
            raise RuntimeError("OPENROUTER_API_KEY is not set")
        req = urllib.request.Request(ENDPOINT, data=json.dumps(body).encode(), method="POST",
                                     headers={"Authorization": f"Bearer {key}",
                                              "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_s) as r:
                return Response(r.status, r.read())
        except urllib.error.HTTPError as e:
            return Response(e.code, e.read())


@dataclass
class FixtureTransport:
    """Answers in order from a list of Response; records what it was asked."""
    responses: list[Response]
    asked: list[dict] = field(default_factory=list)

    def post(self, body: dict) -> Response:
        self.asked.append(body)
        if not self.responses:
            raise AssertionError("fixture transport exhausted")
        return self.responses.pop(0)


def classify(status: int, payload: object, n: int) -> str:
    text = json.dumps(payload) if not isinstance(payload, str) else payload
    if status == 200 and isinstance(payload, dict):
        got = sum(1 for d in payload.get("data", []) if d.get("b64_json"))
        return "ok" if got >= n else ("partial" if got > 0 else ("refused" if REFUSAL_RE.search(text) else "error"))
    if status in {400, 403, 422} and REFUSAL_RE.search(text):
        return "refused"
    return "error"


def generate(body: dict, transport, out_dir: Path, *, call_id: str, route: str, unit: str,
             sleep=time.sleep) -> dict:
    """One call (plus at most one retry on 429/502). Writes calls/<id>.json and
    candidates/<sha>.png + .json; returns the CallRecord of the final attempt."""
    calls = out_dir / "calls"
    cands = out_dir / "candidates"
    calls.mkdir(parents=True, exist_ok=True)
    cands.mkdir(parents=True, exist_ok=True)
    attempt = 0
    while True:
        attempt += 1
        resp = transport.post(body)
        try:
            payload = json.loads(resp.body.decode() or "null")
        except (UnicodeDecodeError, json.JSONDecodeError):
            payload = resp.body.decode(errors="replace")
        status = classify(resp.status, payload, body["n"])
        images = []
        if isinstance(payload, dict):
            for i, d in enumerate(payload.get("data", [])):
                if not d.get("b64_json"):
                    continue
                raw = base64.b64decode(d["b64_json"])
                sha = L.sha256_bytes(raw)
                (cands / f"{sha}.png").write_bytes(raw)
                from PIL import Image
                import io
                with Image.open(io.BytesIO(raw)) as im:
                    size = list(im.size)
                L.write_json(cands / f"{sha}.json", {"sha256": sha, "callId": call_id, "route": route,
                                                     "unit": unit, "index": i, "size": size})
                images.append(sha)
        record = {"callId": call_id if attempt == 1 else f"{call_id}.retry", "route": route, "unit": unit,
                  "request": redact(body), "requestSha": request_sha(body), "status": status,
                  "httpStatus": resp.status, "attempt": attempt,
                  "errorBody": None if status in {"ok", "partial"} else payload,
                  "usage": payload.get("usage") if isinstance(payload, dict) else None,
                  "images": images,
                  "revisedPrompts": [d.get("revised_prompt") for d in payload.get("data", [])]
                  if isinstance(payload, dict) else []}
        L.write_json(calls / f"{record['callId']}.json", record)
        if resp.status in RETRY_STATUS and attempt == 1:
            sleep(RETRY_WAIT_S)
            continue
        return record
