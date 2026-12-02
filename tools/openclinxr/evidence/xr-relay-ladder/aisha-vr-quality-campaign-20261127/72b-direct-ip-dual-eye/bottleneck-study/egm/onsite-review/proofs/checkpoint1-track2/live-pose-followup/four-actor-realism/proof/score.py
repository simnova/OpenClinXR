#!/usr/bin/env python3
"""Four-actor realism scorer: Mac XR-relay + native Quest arms.

Reads raw runs (Mac batch dirs, native worker-result.json + sibling
native-control state snapshots), emits under --out (default: this script's
dir, i.e. proof/):
  trace.jsonl            concise trace-only sanitized per-arm records
  summary.json           per-arm steady metrics, SS gates, input+output digests
  verdict.txt            one-paragraph coordinator-ready verdict
  raw/<stem>.jsonl.gz    digest-checked sanitized raw series per arm

Never touches devices/repo/board. Sanitized only: loopback capability URLs,
tokens, key/cert paths, html/stderr blobs are stripped. Quest profiler
counters come from native inputs only; no Mac headset GPU claim is made.
No cross-clock intervals are computed; every metric carries its clock domain.
No production/worn claim; SS gated at >= 85.5 sustained.

CLI:
  score.py --mac <BATCH_DIR>=<ACTORS> [--mac ...] \\
           --native <WORKER_RESULT_JSON>=<ACTORS> [--native ...] \\
           [--warmup 5.0] [--ss-gate 85.5] [--out DIR]
"""

import argparse
import gzip
import hashlib
import json
import statistics
import sys
from pathlib import Path

SS_DEFAULT = 85.5
WARMUP_DEFAULT = 5.0

DROP_KEYS = {
    "base", "driverBase", "lane_dir", "laneDir", "origin", "page",
    "html", "stderr", "stdout", "ownerToken", "token", "privateKey",
    "key", "cert", "keyPem", "leafPem",
}


def sanitize(obj):
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            if k in DROP_KEYS or "token" in k.lower() or "private" in k.lower():
                continue
            if k in ("ready", "request") and isinstance(v, dict):
                out[k] = {kk: vv for kk, vv in v.items()
                          if kk in ("secure", "visibility", "ready")}
                continue
            out[k] = sanitize(v)
        return out
    if isinstance(obj, list):
        return [sanitize(v) for v in obj]
    if isinstance(obj, str):
        if obj.startswith("http://") or obj.startswith("https://"):
            return "<redacted-loopback-url>"
        if "key.pem" in obj or ".pem" in obj:
            return "<redacted-key-path>"
        return obj
    return obj


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def series_stats(times_ms, warmup_sec):
    """Steady-interval stats on a single same-clock ms series (5 s trim)."""
    if not times_ms or len(times_ms) < 10:
        return None, "short-window"
    t0 = times_ms[0] + warmup_sec * 1000.0
    steady = [t for t in times_ms if t >= t0]
    if len(steady) < 10:
        return None, "short-window-after-warmup"
    deltas = [b - a for a, b in zip(steady, steady[1:])]
    if any(d < 0 for d in deltas):
        return None, "non-monotonic"
    s = sorted(deltas)
    n = len(s)
    q = lambda p: s[min(n - 1, int(n * p))]
    med = statistics.median(s)
    span = steady[-1] - steady[0]
    hz = (len(steady) - 1) * 1000.0 / span if span > 0 else 0.0
    return dict(n=len(steady), spanMs=round(span, 3),
                p50Ms=round(q(0.50), 3), p95Ms=round(q(0.95), 3),
                p99Ms=round(q(0.99), 3), maxMs=round(s[-1], 3),
                gapsOver2xMedian=sum(1 for d in deltas if d > 2 * med),
                hz=round(hz, 3)), None


def pct(sorted_vals, p):
    if not sorted_vals:
        return None
    return sorted_vals[min(len(sorted_vals) - 1, int(len(sorted_vals) * p))]


def score_mac(batch_dir, actors, warmup, gate):
    batch_dir = Path(batch_dir)
    rec = {"kind": "mac", "actors": actors,
           "batch": batch_dir.name, "input": str(batch_dir)}
    digests = {}
    batch = json.loads((batch_dir / "batch.json").read_text())
    digests["batch.json"] = sha256_file(batch_dir / "batch.json")
    rec["config"] = sanitize(batch.get("config", {}))
    rec["elapsedSec"] = batch.get("elapsedSec")
    rung_dirs = sorted(batch_dir.glob("rung-*"))
    assert rung_dirs, f"no rung dirs in {batch_dir}"
    rec["rungs"] = []
    raw_lines = []
    for rd in rung_dirs:
        r = {"rung": rd.name}
        res = json.loads((rd / "result.json").read_text())
        digests[f"{rd.name}/result.json"] = sha256_file(rd / "result.json")
        m = (res.get("decodeTrace") or {}).get("metrics", {})
        live = res.get("liveDetails", {}) or {}
        # Exact yaw / rejects (same XR-window counters, no cross-clock math).
        r["yawDeg"] = {"L": live.get("yawDegL"), "R": live.get("yawDegR"),
                       "clock": "xr-window-counter"}
        r["drawReject"] = {
            "pairedDraws": live.get("pairedDraws"),
            "drawsL": live.get("drawsL"), "drawsR": live.get("drawsR"),
            "rejects": live.get("rejects"),
            "rejectZero": live.get("rejectZero"),
            "rejectCoverage": live.get("rejectCoverage"),
            "liveFreshPoseSeq": live.get("freshPoseSeq"),
            "liveFreshEpoch": live.get("freshEpoch"),
            "liveXrFrameLast": live.get("xrFrameLast"),
            "clock": "xr-window-counter"}
        # Steady 5 s-trimmed XR-window timing (each series its own clock).
        ts = res.get("timingSeries") or {}
        raf, draws = ts.get("rafTimes"), ts.get("drawTimes")
        timing = {}
        st, err = series_stats(list(raf), warmup)
        timing["xrRaf"] = {"stats": st, "error": err,
                           "clock": "xr-raf-clock"}
        st, err = series_stats(list(draws), warmup)
        timing["freshStereo"] = {"stats": st, "error": err,
                                 "clock": "fresh-draw-clock"}
        if raf and len(raf) > 1:
            start, end = raf[0] + warmup * 1000, raf[-1]
            in_window = [t for t in draws if start <= t <= end]
            gaps = [b - a for a, b in zip([start] + in_window,
                                          in_window + [end])]
            timing["freshWithinXrWindow"] = {
                "hz": round(len(in_window) * 1000 / (end - start), 3)
                if end > start else 0.0,
                "n": len(in_window), "spanMs": round(end - start, 3),
                "maxGapMs": round(max(gaps), 3) if gaps else None,
                "clock": "fresh-draw-clock-within-xr-window"}
            raw_lines.append({"kind": "xr_raf_times_ms",
                              "clock": "xr-raf-clock",
                              "values": list(raf)})
            raw_lines.append({"kind": "fresh_draw_times_ms",
                              "clock": "fresh-draw-clock",
                              "values": list(draws)})
        r["timing"] = timing
        xr_hz = (timing.get("xrRaf") or {}).get("stats", {}).get("hz", 0) or 0
        fr_hz = (timing.get("freshWithinXrWindow") or {}).get("hz", 0) or 0
        r["ssGate"] = {"gate": gate, "xrRafHz": xr_hz, "freshHz": fr_hz,
                       "pass": bool(fr_hz >= gate and xr_hz >= gate)}
        # Decode-path counters (receiver clock domain).
        r["decode"] = sanitize({
            "paired": m.get("paired"), "submitted": m.get("submitted"),
            "freshUploads": m.get("freshUploads"),
            "reprojectDraws": m.get("reprojectDraws"),
            "appDrawHz": m.get("appDrawHz"), "xrRafHz": m.get("xrRafHz"),
            "decodedL": m.get("decodedL"), "decodedR": m.get("decodedR"),
            "orphanOutputs": m.get("orphanOutputs"),
            "reconfigures": m.get("reconfigures"),
            "laterEyeGapP95Ms": m.get("laterEyeGapP95Ms"),
            "ingressStallsOver30ms": m.get("ingressStallsOver30ms"),
            "rttP95Ms": m.get("rttP95Ms"), "rttN": m.get("rttN"),
            "rttRejected": m.get("rttRejected"), "rttEchoes": m.get("rttEchoes"),
            "rxMatchSkewP95Ms": m.get("rxMatchSkewP95Ms"),
            "rxMatchResidenceP95Ms": m.get("rxMatchResidenceP95Ms"),
            "drawErrors": m.get("drawErrors"),
            "clock": "receiver-clock"})
        # Producer: gateway write p95 (gateway mono clock) + yaw coverage.
        prows = [(rd / "producer.jsonl").read_text().splitlines()]
        prod = [json.loads(l) for l in prows[0] if l.strip()]
        digests[f"{rd.name}/producer.jsonl"] = sha256_file(rd / "producer.jsonl")
        nr = sorted(x["ms"] for x in prod
                    if x.get("ev") == "network-result"
                    and isinstance(x.get("ms"), (int, float)))
        r["gatewayWrite"] = {
            "n": len(nr),
            "p50Ms": round(statistics.median(nr), 3) if nr else None,
            "p95Ms": round(pct(nr, 0.95), 3) if nr else None,
            "p99Ms": round(pct(nr, 0.99), 3) if nr else None,
            "maxMs": round(nr[-1], 3) if nr else None,
            "clock": "gateway-mono-clock"}
        raw_lines.append({"kind": "gateway_write_ms",
                          "clock": "gateway-mono-clock", "values": nr})
        from collections import Counter
        adm = [x for x in prod if x.get("ev") == "admit"]
        sub = [x for x in prod if x.get("ev") == "submit"]
        r["yawCoverage"] = {
            "admit": dict(Counter(x.get("yaw_deg") for x in adm)),
            "submit": dict(Counter(x.get("yaw_deg") for x in sub)),
            "clock": "gateway-mono-clock"}
        summ = [x for x in prod if x.get("ev") == "summary"]
        r["gatewaySummary"] = sanitize(summ[0]) if summ else None
        # Browser ticks: capture-to-callback + pre/post pressure (browser clock).
        brows = [json.loads(l) for l in
                 (rd / "browser-source.jsonl").read_text().splitlines()
                 if l.strip()]
        digests[f"{rd.name}/browser-source.jsonl"] = sha256_file(
            rd / "browser-source.jsonl")
        last = brows[-1]
        r["browserFinal"] = sanitize({
            "ticks": len(brows),
            "rendered": last.get("rendered"),
            "encodeCalls": last.get("encodeCalls"),
            "callbacksL": last.get("callbacksL"),
            "callbacksR": last.get("callbacksR"),
            "admittedPairs": last.get("admittedPairs"),
            "postOk": last.get("postOk"),
            "clock": "browser-tick-clock"})
        r["pressurePreAdmission"] = sanitize({
            "droppedPreAdmission": last.get("droppedPreAdmission"),
            "droppedMismatch": last.get("droppedMismatch"),
            "clock": "browser-tick-clock"})
        r["pressurePost"] = sanitize({
            "backpressureSkips": last.get("backpressureSkips"),
            "pendingOverflows": last.get("pendingOverflows"),
            "offeredPairs": last.get("offeredPairs"),
            "post409": last.get("post409"),
            "postErrors": last.get("postErrors"),
            "queueL": last.get("queueL"), "queueR": last.get("queueR"),
            "clock": "browser-tick-clock"})
        le = [v for v in (last.get("laterEyeMs") or [])
              if isinstance(v, (int, float))]
        le_sorted = sorted(le)
        r["browserLaterEyeWindow"] = {
            "n": len(le_sorted),
            "p50Ms": round(statistics.median(le_sorted), 3)
            if le_sorted else None,
            "p95Ms": round(pct(le_sorted, 0.95), 3) if le_sorted else None,
            "maxMs": round(le_sorted[-1], 3) if le_sorted else None,
            "note": "rolling browser-clock window; not comparable "
                    "across clocks",
            "clock": "browser-tick-clock"}
        raw_lines.append({"kind": "browser_tick_series", "clock": "browser-tick-clock",
                          "values": sanitize([
                              {k: t.get(k) for k in (
                                  "tMs", "rendered", "encodeCalls",
                                  "callbacksL", "callbacksR", "admittedPairs",
                                  "postOk", "droppedPreAdmission",
                                  "backpressureSkips", "post409",
                                  "postErrors", "polls", "pollEmpty",
                                  "lastAdmittedSeq", "encodedSeq")}
                              for t in brows if t.get("ev") == "tick"])}),
        # Actor witness from browser logs (provenance: browser clock domain).
        fa = last.get("fourActor")
        if fa:
            clones = [{"name": c.get("name"), "offset": c.get("offset"),
                       "casters": c.get("casters"), "meshes": c.get("meshes"),
                       "appliedPhaseSeconds": c.get("appliedPhaseSeconds")}
                      for c in fa.get("clones", [])]
            r["actorWitness"] = {
                "count": fa.get("count"), "actorCount": fa.get("actorCount"),
                "fixture": fa.get("fixture"), "clones": clones,
                "animatedSeconds": fa.get("animatedSeconds"),
                "witnessHow": (fa.get("witness") or {}).get("how"),
                "source": "mac-browser-log-fourActor"}
        else:
            r["actorWitness"] = {
                "count": 1, "actorCount": 1, "fixture": "stock-single-actor",
                "note": "no fourActor overlay in browser logs; stock Mac1 "
                        "single pinned-actor path",
                "source": "mac-browser-log-absent-overlay"}
        r["usefulData"] = res.get("usefulData")
        r["senderRc"] = res.get("senderRc")
        r["requestStatus"] = res.get("requestStatus")
        rec["rungs"].append(r)
    rec["digests"] = digests
    return rec, raw_lines


def score_native(worker_path, actors):
    worker_path = Path(worker_path)
    run_dir = worker_path.parent
    w = json.loads(worker_path.read_text())
    rec = {"kind": "native", "actors": actors,
           "id": w.get("id"), "input": str(worker_path)}
    digests = {"worker-result.json": sha256_file(worker_path)}
    rec["validity"] = sanitize({
        "verdict": w.get("verdict"),
        "evidence_class": w.get("evidence_class"),
        "buffer_stage": w.get("buffer_stage"),
        "errors": (w.get("metrics") or {}).get("errors"),
        "ownedTabCleanup": w.get("ownedTabCleanup")})
    m = w.get("metrics", {}) or {}
    s = w.get("settings", {}) or {}
    fi = m.get("frameInterval", {}) or {}
    cpu = m.get("cpu", {}) or {}
    rec["timingNativeRaf"] = sanitize({
        "fps": m.get("fps"),
        "frameInterval": fi,
        "cpuWall": cpu,
        "clock": "native-raf-clock"})
    fps = m.get("fps") or 0
    rec["configSnapshot"] = sanitize({
        "preset": s.get("preset"), "samples": s.get("samples"),
        "actualSamples": s.get("actualSamples"),
        "scale": s.get("scale"), "ffr": s.get("ffr"),
        "seconds": s.get("seconds"), "warmSec": s.get("warmSec"),
        "actors": s.get("actors"),
        "raster": s.get("raster")})
    rec["counters"] = sanitize({
        "draw": m.get("draw"),
        "hiddenCaster": {k: (m.get("hiddenCaster") or {}).get(k) for k in (
            "touchedCount", "mainSubmitted", "mainSkipped",
            "shadowPassed", "hiddenShadowPassed")},
        "nativeBoneUpload": m.get("nativeBoneUpload"),
        "motionSteps": m.get("motionSteps"), "lastPose": m.get("lastPose"),
        "clock": "native-raf-clock"})
    rec["actorStudy"] = sanitize(m.get("actorStudy"))
    # Quest profiler counters: native-only graphite block.
    rec["graphiteQuestProfiler"] = sanitize(m.get("gpu"))
    rec["graphiteSource"] = "native-only; no Mac headset GPU implied"
    # State snapshot: motion + 4x/2048/live-stride2 + projection receipt.
    snap = None
    for cand in [run_dir / "native-control" / w.get("id", "") / "result.json"]:
        if cand.exists():
            snap = json.loads(cand.read_text())
            digests["native-state-result.json"] = sha256_file(cand)
            break
    raw_lines = []
    if snap is not None:
        st = snap.get("state", {})
        rec["stateMotion"] = sanitize({
            "nativeRAF": st.get("nativeRAF"),
            "renderedFreshTwoEyeFrames": st.get("renderedFreshTwoEyeFrames"),
            "measurementMs": st.get("measurementMs"),
            "poseProof": st.get("poseProof"),
            "actorAnimatedSeconds": (st.get("actorStudy") or {}).get(
                "animatedSeconds"),
            "actorCount": (st.get("actorStudy") or {}).get("count"),
            "clock": "native-raf-clock"})
        rec["stateSampling"] = sanitize({
            "multiviewSamplesActual": ((st.get("multiview") or {})
                                      .get("actualSamples")),
            "multiviewNumViews": ((st.get("multiview") or {})
                                  .get("numViews")),
            "shadowActual": ((st.get("shadowControl") or {}).get("actual")),
            "shadowStride": ((st.get("shadowControl") or {}).get("stride")),
            "shadowFrozen": ((st.get("shadowControl") or {}).get("frozen")),
            "cadence": (st.get("cadence") or {}).get("requested"),
            "fixedCanvas": st.get("fixedCanvas"),
            "drawBuffer": st.get("drawBuffer")})
        rec["projectionReceipt"] = sanitize({
            "layerType": st.get("layerType"),
            "referenceSpace": st.get("referenceSpace"),
            "nativeRetainReceipt": (st.get("nativeRetain") or {})
            .get("receipt"),
            "visibleProof": st.get("visibleProof"),
            "uploadTransport": st.get("uploadTransport"),
            "sessionFrameRate": st.get("sessionFrameRate")})
        raw_lines.append({"kind": "native_state_excerpt",
                          "clock": "native-raf-clock",
                          "values": sanitize({
                              "id": w.get("id"),
                              "fps": m.get("fps"),
                              "frameInterval": fi,
                              "draw": m.get("draw"),
                              "shadows": m.get("shadows"),
                              "foveation": m.get("foveation"),
                              "actorStudy": m.get("actorStudy"),
                              "graphiteQuestProfiler": m.get("gpu")})})
    else:
        rec["stateMotion"] = {"note": "state snapshot absent"}
        rec["stateSampling"] = {"note": "state snapshot absent"}
        rec["projectionReceipt"] = {"note": "state snapshot absent"}
    gate = None  # filled by caller
    rec["digests"] = digests
    return rec, raw_lines


def parse_pair(spec, kind):
    if "=" not in spec:
        raise ValueError(f"{kind} must be PATH=ACTORS, got {spec!r}")
    path, actors = spec.rsplit("=", 1)
    return path, int(actors)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mac", action="append", default=[],
                    help="Mac batch dir as BATCH_DIR=ACTORS")
    ap.add_argument("--native", action="append", default=[],
                    help="Native worker-result.json as PATH=ACTORS")
    ap.add_argument("--warmup", type=float, default=WARMUP_DEFAULT)
    ap.add_argument("--ss-gate", type=float, default=SS_DEFAULT)
    ap.add_argument("--out", default=str(Path(__file__).resolve().parent))
    args = ap.parse_args()
    if not args.mac and not args.native:
        ap.error("need at least one --mac or --native arm")
    out = Path(args.out)
    raw_dir = out / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    trace, raws, input_digests = [], {}, {}
    for spec in args.mac:
        path, actors = parse_pair(spec, "--mac")
        rec, raw_lines = score_mac(path, actors, args.warmup, args.ss_gate)
        arm_id = f"mac-actors{actors}-{Path(path).name}"
        if arm_id in raws:
            ap.error(f"duplicate arm {arm_id}")
        rec["armId"] = arm_id
        trace.append(rec)
        raws[arm_id] = raw_lines
        input_digests.update({f"{arm_id}/{k}": v
                              for k, v in rec.pop("digests").items()})
    for spec in args.native:
        path, actors = parse_pair(spec, "--native")
        rec, raw_lines = score_native(path, actors)
        fps = ((rec.get("timingNativeRaf") or {}).get("fps")) or 0
        rec["ssGate"] = {"gate": args.ss_gate, "fps": round(fps, 3),
                         "pass": bool(fps >= args.ss_gate)}
        arm_id = f"native-actors{actors}-{Path(path).parent.name}"
        if arm_id in raws:
            ap.error(f"duplicate arm {arm_id}")
        rec["armId"] = arm_id
        trace.append(rec)
        raws[arm_id] = raw_lines
        input_digests.update({f"{arm_id}/{k}": v
                              for k, v in rec.pop("digests").items()})
    # Write trace JSONL.
    trace_path = out / "trace.jsonl"
    with open(trace_path, "w") as f:
        for rec in trace:
            f.write(json.dumps(rec, sort_keys=True) + "\n")
    # Digest-checked gzip raw evidence (sanitized derived series only).
    output_digests = {}
    for stem, lines in raws.items():
        gz_path = raw_dir / f"{stem}.sanitized.jsonl.gz"
        payload = "".join(json.dumps(sanitize(l), sort_keys=True) + "\n"
                          for l in lines).encode()
        with gzip.open(gz_path, "wb") as g:
            g.write(payload)
        digest = sha256_file(gz_path)
        # Digest check: re-read and verify.
        with gzip.open(gz_path, "rb") as g:
            check = hashlib.sha256(g.read()).hexdigest()
        assert check == hashlib.sha256(payload).hexdigest(), \
            f"digest mismatch on {gz_path}"
        output_digests[gz_path.name] = digest
    summary = {
        "warmupSec": args.warmup, "ssGate": args.ss_gate,
        "arms": [],
        "inputDigests": input_digests,
        "outputDigests": output_digests,
        "notes": [
            "metrics carry explicit clock domains; no cross-clock "
            "intervals computed",
            "Quest profiler counters are native-only; no Mac headset "
            "GPU implied",
            "sanitized: loopback URLs, tokens, key paths, html/stderr "
            "stripped",
            "no source-resolution or refresh claim beyond proven fields",
            "no production or worn-headset claim",
        ],
    }
    verdict_bits = []
    for rec in trace:
        if rec["kind"] == "mac":
            for r in rec["rungs"]:
                g = r["ssGate"]
                summary["arms"].append({
                    "arm": f"{rec['armId']}/{r['rung']}",
                    "freshHz": g["freshHz"], "xrRafHz": g["xrRafHz"],
                    "yawDeg": r["yawDeg"],
                    "rejects": r["drawReject"]["rejects"],
                    "gatewayWriteP95Ms": r["gatewayWrite"]["p95Ms"],
                    "actorWitness": r["actorWitness"].get("count"),
                    "ssPass": g["pass"]})
                verdict_bits.append(
                    f"mac{rec['actors']} fresh {g['freshHz']} / xr "
                    f"{g['xrRafHz']} Hz -> {'SS-PASS' if g['pass'] else 'SS-FAIL'}")
        else:
            g = rec["ssGate"]
            summary["arms"].append({
                "arm": rec["armId"],
                "fps": g["fps"],
                "intervalP95Ms": ((rec.get("timingNativeRaf") or {})
                                  .get("frameInterval", {}) or {}).get("p95"),
                "verdict": (rec.get("validity") or {}).get("verdict"),
                "actorCount": (rec.get("actorStudy") or {}).get("count"),
                "ssPass": g["pass"]})
            verdict_bits.append(
                f"native{rec['actors']} {g['fps']} fps -> "
                f"{'SS-PASS' if g['pass'] else 'SS-FAIL'}")
    overall = all(a["ssPass"] for a in summary["arms"])
    summary["overallSsPass"] = overall
    summary["verdict"] = ("SS-PASS all arms >= %.1f Hz sustained; still no "
                          "production/worn claim" % args.ss_gate) if overall \
        else ("SS-FAIL (" + "; ".join(verdict_bits) + "); gated until "
              ">= %.1f sustained; no production/worn claim" % args.ss_gate)
    with open(out / "summary.json", "w") as f:
        json.dump(summary, f, indent=2, sort_keys=True)
    with open(out / "verdict.txt", "w") as f:
        f.write(summary["verdict"] + "\n")
    print(json.dumps(summary, indent=2, sort_keys=True))
    return 0 if overall else 1


if __name__ == "__main__":
    sys.exit(main())
