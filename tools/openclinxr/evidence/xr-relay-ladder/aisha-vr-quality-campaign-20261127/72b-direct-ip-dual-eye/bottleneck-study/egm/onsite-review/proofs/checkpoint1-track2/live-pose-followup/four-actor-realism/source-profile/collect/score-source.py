#!/usr/bin/env python3
"""score-source.py — offline evidence reduction for four-actor source profiling.

Takes explicit LABEL=BATCH pairs (batch = ward-ladder batch dir holding
rung-090/{result.json,producer.jsonl,browser-source.jsonl}) and emits one
compact JSONL row per trial. No hardware, no network, no secrets archived.

Per trial the row joins:
  - true full-window fresh rate vs source admission via join-ward-ladder.py
    (imported, not copied): freshWithinXrWindow Hz vs sourceAdmit Hz,
    receipt (epoch,seq) join, 5-phase yaw coverage, capDigest exactness,
  - actor count + exact fixture proof: ward-ready actualSamples==4,
    eye 1792x1792, canvas 3584x1792, 12 Mbps/eye; shadow 2048 stride2 is
    fixture-attested (preflight/stages-proof), not per-receipt,
  - proximity restoration: restore rc==0, closed, resolved XR session,
  - timing p95: CPU renderMs, sparse GL gpu.ms, encode residence encResMs,
    gateway-write submitMs, tick-ring laterEyeMs; setup failures (failStage /
    error / unreadable inputs) reported separately, never mixed into timing,
  - outcome comes from liveDetails receipts + usefulData; the last browser
    tick may be teardown (incl. a final no-viewer session) so progress
    counters are read from the max-progress tick, never the last line.

Optional separate scopes (kept, never merged into rung timing):
  --optical PATH  result-optical.json decoded-capture witness (pass-through,
                  no timing conclusions),
  --vislab DIR    static compare/*.json reports (bit-exact poses A/B +
                  baseline repeat).

Outputs (collect dir only): trials JSONL rows + a small evidence-export.json
manifest with durable absolute raw paths + sha256 hashes. Owner tokens,
base URLs, bind IPs, cert paths and time-of-day fields are stripped/scanned.

Usage:
  python3 score-source.py actors4-timed=<batchDir> [...] [--optical <f>]
      [--vislab <dir>] [--out trials.jsonl] [--export evidence-export.json]
      [--join <join-ward-ladder.py>] [--warmup 5.0]
Exit 0 iff every row is setup-clean, every rung join passes, optical and
vislab (when given) are exact, and the secret scan is clean. Fresh-vs-85.5
is reported honestly per arm (freshGate85_5); it is not assumed.
"""
import hashlib
import importlib.util
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_JOIN = HERE.parents[2] / "ward-live" / "integrated" \
    / "join-ward-ladder.py"
SECRET_NEEDLES = ("ownerToken", "192.168.", ".pem", "BEGIN PRIVATE",
                  "leaf.pem", "key.pem", "Authorization", "cookie")


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_join(join_path):
    spec = importlib.util.spec_from_file_location(
        "join_ward_ladder", str(join_path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def sanitize(obj):
    """Drop credential/URL-like fields; keep everything else."""
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            if k in ("ownerToken", "base", "lane_dir", "laneDir", "bind",
                     "cert", "key", "url", "origin"):
                continue
            if k == "pageOpts" and isinstance(v, dict):
                v = {kk: vv for kk, vv in v.items() if kk != "ownerToken"}
            out[k] = sanitize(v)
        return out
    if isinstance(obj, list):
        return [sanitize(v) for v in obj]
    return obj


def read_ticks(path):
    ticks, n_lines = [], 0
    with open(path) as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            n_lines += 1
            try:
                o = json.loads(line)
            except json.JSONDecodeError:
                continue
            ticks.append(sanitize(o))
    return [o for o in ticks if o.get("ev") == "tick"], n_lines


def progress_tick(ticks):
    """Max-progress tick; the physical last line may be teardown."""
    if not ticks:
        return {}, False
    best, best_k = ticks[0], None
    for t in ticks:
        k = (t.get("admittedPairs") or 0, t.get("encodedSeq") or 0)
        if best_k is None or k >= best_k:
            best, best_k = t, k
    last = ticks[-1]
    teardown_like = (last.get("done") is not None
                     or last.get("failReason") is not None
                     or (last.get("admittedPairs") or 0) < best_k[0])
    return best, bool(teardown_like)


def quant(vals, q):
    a = sorted(v for v in vals if isinstance(v, (int, float)))
    if not a:
        return None
    return a[min(len(a) - 1, int(q * len(a)))]


def score_trial(label, batch_dir, join_mod, warmup):
    row = {"label": label, "scope": "rung-090", "batchDir": str(batch_dir)}
    setup = {}
    try:
        rung = batch_dir / "rung-090"
        res = json.loads((rung / "result.json").read_text())
        setup = {"usefulData": bool(res.get("usefulData")),
                 "failStage": res.get("failStage"),
                 "error": res.get("error"),
                 "senderRc": res.get("senderRc"),
                 "teardownSigint": res.get("senderRc") == 130}
        setup["setupFailure"] = bool(res.get("failStage") or res.get("error"))
        ld = res.get("liveDetails") or {}
        row["proximity"] = {
            "restoreRc": (res.get("restore") or {}).get("rc"),
            "closed": res.get("closed"),
            "requestStatus": res.get("requestStatus"),
            "originPinned": res.get("origin") == "http://127.0.0.1:60612",
            "bootstrapRemoved": res.get("bootstrapRemovedBeforeMedia"),
            "xrMode": (res.get("liveDetails") or {}).get("xrMode"),
            "liveProof": bool(ld.get("proof"))}
        row["batch"] = res.get("batch")
        row["receiptN"] = ld.get("receiptN")
        # Fixture proof from producer ward-ready receipt (fail-closed guard
        # lives in the overlay: actualSamples !== 4 refuses the run).
        wr = None
        for line in (rung / "producer.jsonl").read_text().splitlines():
            try:
                o = json.loads(line)
            except json.JSONDecodeError:
                continue
            if o.get("ev") == "ward-ready":
                wr = o.get("receipt") or {}
                break
        fx = {"actorCount": ((wr or {}).get("fourActor") or {}).get(
            "actorCount"),
            "actualSamples": (wr or {}).get("actualSamples"),
            "eye": (wr or {}).get("eye"),
            "canvas": (wr or {}).get("canvas"),
            "raster": (wr or {}).get("raster"),
            "bitrateMbpsPerEye": (wr or {}).get("bitrateMbpsPerEye"),
            "codec": (wr or {}).get("codec"),
            "yawCycle": "0,1,-1,4,-4",
            "shadowStride2": "fixture-attested (preflight/stages-proof; "
                             "live 2048 stride2, not per-receipt)"}
        fx["fixtureExact"] = (fx["actualSamples"] == 4
                              and list(fx["eye"] or []) == [1792, 1792]
                              and fx["raster"] == "1792x1792"
                              and fx["bitrateMbpsPerEye"] == 12)
        row["fixture"] = fx
        # Strict join via the shared scorer (full window, warmup-gated).
        jr = join_mod.summarize_rung(rung, warmup, 90)
        row["join"] = {
            "pass": bool(jr.get("pass")),
            "reasonN": len(jr.get("reasons") or []),
            "reasons": (jr.get("reasons") or [])[:8],
            "freshHz": ((jr.get("timing") or {}).get("freshWithinXrWindow")
                        or {}).get("hz"),
            "xrRafHz": ((jr.get("timing") or {}).get("xrRaf") or {}).get(
                "hz"),
            "sourceAdmitHz": ((jr.get("timing") or {}).get("sourceAdmit")
                              or {}).get("hz"),
            "sourceClock": (jr.get("timingFlags") or {}).get("sourceClock"),
            "drawn": ((jr.get("counts") or {}).get("pairedDraws")),
            "coverageRejects": (jr.get("counts") or {}).get(
                "coverageRejects"),
            "phaseDrawn": jr.get("phaseDrawn")}
        fh = (jr.get("timing") or {}).get("freshWithinXrWindow") or {}
        row["join"]["freshGate85_5"] = (
            (fh.get("hz") or 0) >= 85.5
            and ((jr.get("timing") or {}).get("xrRaf") or {}).get("hz", 0)
            >= 85.5)
        # Source-side timing from the last progress tick (not teardown).
        ticks, n_lines = read_ticks(rung / "browser-source.jsonl")
        prog, teardown_tick = progress_tick(ticks)
        st = prog.get("srcTiming") or {}
        later = [v for v in (prog.get("laterEyeMs") or [])
                 if isinstance(v, (int, float))]
        row["timing"] = {
            "cpuRenderP95": (st.get("renderMs") or {}).get("p95"),
            "cpuRenderN": (st.get("renderMs") or {}).get("n"),
            "kickToSubmitP95": (st.get("kickToSubmitMs") or {}).get("p95"),
            "glSampledP95": ((st.get("gpu") or {}).get("ms") or {}).get(
                "p95"),
            "glSamples": (st.get("gpu") or {}).get("samples"),
            "glDisjoint": (st.get("gpu") or {}).get("disjoint"),
            "encodeResidenceP95": (st.get("encResMs") or {}).get("p95"),
            "gatewayWriteP95": (st.get("submitMs") or {}).get("p95"),
            "vfAdmitP95": (st.get("vfMs") or {}).get("p95"),
            "srcTimingN": st.get("n"),
            "laterEyeP95": quant(later, 0.95),
            "laterEyeN": len(later),
            "drops": {k: prog.get(k) for k in (
                "droppedPreAdmission", "backpressureSkips",
                "pendingOverflows", "droppedMismatch", "post409",
                "postErrors", "recoveries")},
            "admittedPairs": prog.get("admittedPairs"),
            "postOk": prog.get("postOk"),
            "ticks": len(ticks),
            "teardownTickIgnored": teardown_tick}
        row["hashes"] = {k: sha256_file(rung / f) for k, f in (
            ("result", "result.json"), ("producer", "producer.jsonl"),
            ("browserSource", "browser-source.jsonl"))}
        row["raw"] = {k: str((rung / f).resolve()) for k, f in (
            ("result", "result.json"), ("producer", "producer.jsonl"),
            ("browserSource", "browser-source.jsonl"))}
    except FileNotFoundError as e:
        setup = {"setupFailure": True, "error": f"missing-input: {e.filename}",
                 "usefulData": False, "senderRc": None,
                 "teardownSigint": False}
    except Exception as e:  # scorer guard: structured, never silent
        setup = {"setupFailure": True,
                 "error": f"scorer-exception: {type(e).__name__}: {e}",
                 "usefulData": False, "senderRc": None,
                 "teardownSigint": False}
    row["setup"] = setup
    return row


def score_optical(path):
    d = json.loads(Path(path).read_text())
    checks = d.get("checks") or []
    row = {"label": "optical-four-actor-exact30", "scope": "optical-witness",
           "separate": True, "noTimingConclusions": True,
           "batch": d.get("batch"), "usefulData": d.get("usefulData"),
           "failStage": d.get("failStage"), "error": d.get("error"),
           "checksPass": all(c.get("pass") for c in checks),
           "checkN": len(checks),
           "coded": d.get("coded"),
           "capDigest": d.get("capDigest"),
           "receiptCapDigest": d.get("receiptCapDigest"),
           "digestsMatch": d.get("capDigest") == d.get(
               "receiptCapDigest"),
           "poseSeq": d.get("poseSeq"), "epoch": d.get("epoch"),
           "match": d.get("match")}
    png = Path(path).parent / "optical.png"
    if png.is_file():
        row["pngSha256"] = sha256_file(png)
    row["raw"] = {"resultOptical": str(Path(path).resolve())}
    row["setup"] = {"setupFailure": bool(d.get("failStage") or d.get(
        "error")),
        "usefulData": bool(d.get("usefulData"))}
    return row


def score_vislab(cmp_dir):
    rows = []
    for f in sorted(Path(cmp_dir).glob("*.json")):
        d = json.loads(f.read_text())
        full = d.get("full") or {}
        rows.append({
            "label": f.stem, "scope": "static-compare",
            "shaA": (d.get("sha256") or {}).get("a"),
            "shaB": (d.get("sha256") or {}).get("b"),
            "pixelsDiffer": full.get("pixelsDiffer"),
            "fracDiffer": full.get("fracDiffer"),
            "bitExact": full.get("pixelsDiffer") == 0
            and (d.get("sha256") or {}).get("a") == (
                d.get("sha256") or {}).get("b"),
            "geometry": d.get("geometry"),
            "raw": {"compare": str(f.resolve())},
            "setup": {"setupFailure": False}})
    return rows


def main(argv):
    pairs, optical, vislab, out, export, join_p, warmup = (
        [], None, None, None, None, DEFAULT_JOIN, 5.0)
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--optical":
            i += 1
            optical = argv[i]
        elif a == "--vislab":
            i += 1
            vislab = argv[i]
        elif a == "--out":
            i += 1
            out = Path(argv[i])
        elif a == "--export":
            i += 1
            export = Path(argv[i])
        elif a == "--join":
            i += 1
            join_p = Path(argv[i])
        elif a == "--warmup":
            i += 1
            warmup = float(argv[i])
        elif "=" in a:
            label, batch = a.split("=", 1)
            pairs.append((label, Path(batch)))
        else:
            raise SystemExit(f"usage: score-source.py LABEL=BATCH ... "
                             f"[--optical F --vislab D --out F --export F "
                             f"--join F --warmup S]; bad arg {a!r}")
        i += 1
    if not pairs and optical is None and vislab is None:
        raise SystemExit("no inputs: give at least one LABEL=BATCH")
    out = out or HERE / "trials.jsonl"
    export = export or HERE / "evidence-export.json"
    for _, b in pairs:
        if not b.is_dir():
            raise SystemExit(f"no batch dir {b}")
    join_mod = load_join(join_p)
    rows = [score_trial(label, b, join_mod, warmup) for label, b in pairs]
    if optical is not None:
        rows.append(score_optical(optical))
    if vislab is not None:
        rows.extend(score_vislab(vislab))
    checks = []
    for r in rows:
        if r["scope"] == "rung-090":
            checks.append((f"{r['label']}-setup-clean",
                           not r["setup"].get("setupFailure")))
            checks.append((f"{r['label']}-join-pass",
                           bool(r.get("join", {}).get("pass"))))
            checks.append((f"{r['label']}-fixture-exact",
                           bool((r.get("fixture") or {}).get(
                               "fixtureExact"))))
        elif r["scope"] == "optical-witness":
            checks.append(("optical-checks-pass", bool(r["checksPass"])))
            checks.append(("optical-digest-match", bool(
                r["digestsMatch"])))
        elif r["scope"] == "static-compare":
            checks.append((f"{r['label']}-bit-exact", bool(r["bitExact"])))
    with open(out, "w") as f:
        for r in rows:
            f.write(json.dumps(r, separators=(",", ":"),
                               sort_keys=True) + "\n")
    manifest = {
        "scope": "four-actor-realism/source-profile",
        "warmupSec": warmup,
        "rows": [{"label": r["label"], "scope": r["scope"],
                  "raw": r.get("raw"), "hashes": {
                      k: v for k, v in
                      (r.get("hashes") or {}).items()},
                  **({"pngSha256": r["pngSha256"]}
                     if "pngSha256" in r else {})} for r in rows],
        "checks": checks,
        "secretScan": "pending"}
    blob = sanitize({"rows": rows, "manifest": manifest})
    text = json.dumps(blob, sort_keys=True)
    bad = [n for n in SECRET_NEEDLES if n in text]
    manifest["secretScan"] = "clean" if not bad else f"DIRTY:{bad}"
    export.write_text(json.dumps(sanitize(manifest), indent=1) + "\n")
    ok = all(c[1] for c in checks) and not bad
    for r in rows:
        if r["scope"] == "rung-090":
            j = r.get("join", {})
            t = r.get("timing", {})
            print(f"{r['label']}: setupFail={r['setup'].get('setupFailure')} "
                  f"join={j.get('pass')} fresh={j.get('freshHz')} "
                  f"src={j.get('sourceAdmitHz')} gate85.5={j.get('freshGate85_5')} "
                  f"renderP95={t.get('cpuRenderP95')} "
                  f"glP95={t.get('glSampledP95')} "
                  f"encP95={t.get('encodeResidenceP95')} "
                  f"gwP95={t.get('gatewayWriteP95')}")
        else:
            print(f"{r['label']}: {r['scope']} "
                  f"exact={r.get('bitExact', r.get('checksPass'))}")
    print(f"wrote {out} ({len(rows)} rows) + {export}; "
          f"checks={sum(1 for _, p in checks if p)}/{len(checks)} "
          f"secretScan={manifest['secretScan']}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
