"""Join off-head Quest coverage, decode, and source measurements."""
from collections import defaultdict
import gzip
import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
JOIN = ROOT.parent / "ward-live/integrated/join-ward-ladder.py"


def perc(values, fraction):
    return sorted(values)[max(0, math.ceil(len(values)*fraction)-1)] if values else None


def read_ring(ring):
    stride, values = ring["width"], ring["rows"]
    assert ring["n"] * stride == len(values)
    return [values[i:i+stride] for i in range(0,len(values),stride)]


def receiver_trace(doc, producer):
    trace = doc.get("decodeTrace")
    if not trace:
        return None
    frames = read_ring(trace["frames"])
    groups = defaultdict(dict)
    duplicates = 0
    for seq, sample, recv, decode, submitted, length, sync, eye in frames:
        pair = groups[(seq,sample)]
        duplicates += eye in pair
        pair[eye] = (recv, decode, submitted)
    pair_records = [v for v in groups.values() if len(v)==2]
    paired_unsubmitted = sum(not any(row[2] for row in v.values()) for v in pair_records)
    paired_partially_submitted = sum(sum(bool(row[2]) for row in v.values()) == 1 for v in pair_records)
    interval = doc["timingSeries"]["rafTimes"]
    if len(interval)>1:
        start, end = interval[0]+5000, interval[-1]
        steady = [v for v in pair_records if start <= max(v[0][1],v[1][1]) <= end]
    else:
        steady = []
    counts = trace.get("metrics") or {}
    sent_interior = []
    if len(interval)>1:
        # sample_ms was authored by the Quest clock and carried through to the
        # source and both eye records. Trim trailing in-flight work separately.
        for row in producer:
            if row["ev"] == "render-pose" and start <= row["sample_ms"] <= end-250:
                sent_interior.append((row["pose_seq"],row["sample_ms"]))
    return {
        "sentInterior":len(sent_interior),
        "sentInteriorWithoutDecode":sum(key not in groups for key in sent_interior),
        "sentInteriorWithOneEyeOnly":sum(len(groups.get(key,{}))==1 for key in sent_interior),
        "uniqueDecodedIdentities":len(groups), "uniqueWithBothEyesDecoded":len(pair_records),
        "decodedBothButNeitherDrawMarked":paired_unsubmitted, "partiallyDrawMarked":paired_partially_submitted,
        "duplicateEyeOutputs":duplicates,"leftOnly":sum(set(v)=={0} for v in groups.values()),
        "rightOnly":sum(set(v)=={1} for v in groups.values()),"fixedDecodeRows":len(frames),
        "laterEyeSkewP95Ms":perc([abs(v[0][1]-v[1][1]) for v in steady],.95),
        "recvFinSkewP95Ms":perc([abs(v[0][0]-v[1][0]) for v in steady],.95),
        "pairedDecodeToSubmitP95Ms":perc([max(v[0][2],v[1][2])-max(v[0][1],v[1][1])
                                           for v in steady if v[0][2] and v[1][2]],.95),
        "perEyeSuperseded":counts.get("supersededClosed"),
        "assemblerMismatchRefused":counts.get("mismatchRefused"),
        "fastSubmitIndex":counts.get("fastSubmitIndex"), "steadyMatchedDecodeWitnesses":len(steady),
    }


def read_jsonl(path):
    return [json.loads(line) for line in path.read_text().splitlines()] if path.is_file() else []


def sender_trace(producer, browser):
    network = [row for row in producer if row["ev"] == "network-result"]
    sent = [row["ms"] for row in network if row["ok"]]
    ticks = [row for row in browser if row["ev"] == "tick"]
    fields = ("epoch", "tMs", "latestSeq", "admittedPairs", "droppedPreAdmission",
              "backpressureSkips", "post409", "postErrors", "recoveries")
    return {
        "successfulWrites": len(sent),
        "successfulWriteP95Ms": perc(sent,.95),
        "successfulWritesOver30Ms": sum(ms > 30 for ms in sent),
        "writeFailures": [
            {key: row[key] for key in ("pose_seq", "epoch", "ms", "detail")}
            for row in network if not row["ok"]
        ],
        "lastBrowserTick": {key:ticks[-1].get(key) for key in fields} if ticks else None,
    }


def score(batch, treatment, *, archive_root=ROOT/"runs", relative_base=ROOT):
    scored = subprocess.run([sys.executable,str(JOIN),str(batch)],capture_output=True,text=True)
    if not scored.stdout.strip():
        raise RuntimeError(f"Ward scorer failed for {batch}: {scored.stderr.strip()}")
    for rung in json.loads(scored.stdout)["rungs"]:
        directory = batch/rung["rung"]
        doc = json.loads((directory/"result.json").read_text())
        evidence = archive_root/doc["id"]
        evidence.mkdir(parents=True,exist_ok=True)
        producer = read_jsonl(directory/"producer.jsonl")
        browser = read_jsonl(directory/"browser-source.jsonl")
        hashes={}
        for name in ("result.json","producer.jsonl","browser-source.jsonl"):
            f=directory/name
            if f.is_file():
                raw=f.read_bytes()
                if name == "browser-source.jsonl":
                    # The browser driver URL includes a temporary control token.
                    raw = "".join(json.dumps({**row, "base": "(redacted)"} if "base" in row else row,
                                             separators=(",",":"))+"\n" for row in browser).encode()
                (evidence/(name+".gz")).write_bytes(gzip.compress(raw,mtime=0))
                hashes[name]=hashlib.sha256(raw).hexdigest()
        live=doc.get("liveDetails") or {}
        pacing=live.get("receiverPacing") or {}
        counters=dict(pacing)
        match=counters.pop("match",None)
        if match:
            match=dict(match)
            match["skewP95Ms"]=perc(match.pop("skewMs",[]),.95)
            match["residenceP95Ms"]=perc(match.pop("residenceMs",[]),.95)
        ages=counters.pop("ageAtDrawMs",[])
        counters["ageAtDrawP95Ms"]=perc(ages,.95)
        yield {
            "id":doc["id"],"treatment":treatment,"config":doc.get("config"),
            "stage":"quest-stereo-pairing","validity":"physical-quest" if live.get("pairedDraws") else "harness-error" if doc.get("error") else "no-media",
            "provisionalDiagnostic":True,"transportQualification":"PENDING_DEDICATED_LINK",
            "metrics":rung,"receiver":counters,"decodeTrace":receiver_trace(doc,producer),
            "senderTrace":sender_trace(producer,browser),
            "matcher":match or live.get("receiverMatch") or live.get("rxMatch"),
            "proximityRestoreRc":(doc.get("restore") or {}).get("rc"),"tabClosed":doc.get("closed"),
            "archive":str(evidence.relative_to(relative_base)),"archivePayloadSha256":hashes,
        }


if __name__ == "__main__":
    for spec in sys.argv[1:]:
        path, treatment=spec.split("=",1)
        for row in score(Path(path),treatment):
            print(json.dumps(row,separators=(",",":")))
