"""Join and archive the Mac encoder ladder and physical Quest experiments."""
import gzip
import hashlib
import json
import math
from pathlib import Path
import statistics
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
SCORER = ROOT.parent / "ward-live" / "integrated" / "join-ward-ladder.py"


def read_jsonl(path):
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def percentile(values, fraction):
    return sorted(values)[max(0, math.ceil(len(values) * fraction) - 1)] if values else None


def archive(run, name, out):
    path = run / name
    if not path.is_file():
        return None
    raw = path.read_bytes()
    (out / (name + ".gz")).write_bytes(gzip.compress(raw, mtime=0))
    return hashlib.sha256(raw).hexdigest()


def read_mac(root):
    summary = json.loads((root / "ladder-summary.json").read_text())
    if not summary["rungs"]:
        yield {"id": f"{root.name}-startup", "stage": "mac-encoded-ward",
               "settings": {"targetHz": summary["rates"]}, "metrics": {"blocker": summary["blocker"]},
               "validity": "harness-error"}
    for rate, rung in summary["rungs"].items():
        yield {"id": f"{root.name}-{rate}", "stage": "mac-encoded-ward",
               "settings": {"targetHz": int(rate), "bitrateMbpsPerEye": summary["mbpsPerEye"],
                            "perEye": [1792, 1792], "msaa": 4},
               "metrics": rung, "validity": "mac-only" if rung.get("valid") else "harness-error"}


def read_quest(batch, treatment):
    proc = subprocess.run([sys.executable, str(SCORER), str(batch)], text=True,
                          check=False, stdout=subprocess.PIPE)
    scores = json.loads(proc.stdout)["rungs"]
    for score in scores:
        run = batch / score["rung"]
        result = json.loads((run / "result.json").read_text())
        out = ROOT / "runs" / result["id"]
        out.mkdir(parents=True, exist_ok=True)
        hashes = {name: archive(run,name,out) for name in
                  ("result.json", "producer.jsonl", "browser-source.jsonl")}
        producer = read_jsonl(run / "producer.jsonl") if (run / "producer.jsonl").exists() else []
        browser = read_jsonl(run / "browser-source.jsonl") if (run / "browser-source.jsonl").exists() else []
        wd = next((row for row in producer if row["ev"] == "ward-ready"), None)
        encoded = [row for row in producer if row["ev"] == "encoded-offer"]
        transports = [row for row in producer if row["ev"] == "network-result"]
        receiver = (result.get("liveDetails") or {}).get("receiverPacing") or {}
        age = receiver.get("ageAtDrawMs") or []
        key = lambda row: (row["epoch"], row["pose_seq"])
        steady = [row for row in encoded if row["mono_us"] >= encoded[0]["mono_us"] + 5_000_000]
        steady_ids = {key(row) for row in steady}
        t = [row for row in transports if key(row) in steady_ids]
        last_tick = next((row for row in reversed(browser) if row["ev"] == "tick"), {})
        extra = {k: last_tick.get(k) for k in ("rendered", "callbacksL", "callbacksR", "idleTicks",
                 "backpressureSkips", "droppedPreAdmission", "droppedMismatch", "post409", "postErrors",
                 "latestPoseSeq", "pollErrors")}
        extra.update(
            pairedAtReceiver=(result.get("finalHook") or {}).get("paired"),
            encQualifiedWard=wd,
            encodedOffers=len(encoded),
            transportAccepted=sum(x["ok"] for x in transports),
            transportRefused=sum(not x["ok"] for x in transports),
            laterEyeP95Ms=percentile([x["later_ms"] for x in encoded if isinstance(x.get("later_ms"), (int,float))], .95),
            sendP95Ms=percentile([x["ms"] for x in t if x["ok"]], .95),
            maxKeyBytesPerEye=max((max(x["bytesL"],x["bytesR"]) for x in encoded
                                    if x["keyL"] or x["keyR"]),default=None),
            receiver=dict({k: v for k, v in receiver.items() if k != "ageAtDrawMs"},
                          localAgeAtDrawMedianMs=statistics.median(age) if age else None,
                          localAgeAtDrawP95Ms=percentile(age,.95)),
        )
        validity = "physical-quest" if score.get("counts", {}).get("receiptN",0) else (
            "harness-error" if result.get("error") else "no-media")
        yield dict(id=result["id"], stage="live-encoded-ward", treatment=treatment,
                   validity=validity, provisionalDiagnostic=True,
                   transportQualification="PENDING_DEDICATED_LINK",
                   settings=result.get("config"), metrics=score, stageCounters=extra,
                   route=result.get("route"), closed=result.get("closed"),
                   proximityRestoreRc=(result.get("restore") or {}).get("rc"),
                   archive=str(out.relative_to(ROOT)), sourceTraceSha256=hashes)


if __name__ == "__main__":
    pilot = json.loads((ROOT/"pilot/prior-atlas-90/summary.json").read_text())["report"]
    rows = [{"id":"prior-atlas-90","stage":"mac-encoded-ward","validity":"preflight-with-drain",
             "settings":{"targetHz":90,"bitrateMbpsPerEye":12,"msaa":4},
             "metrics":{k:pilot[k] for k in ("outputs","offerWindowMs","admittedPairs",
                                           "droppedPreAdmission","pairedLatencyMs")}}]
    for name in ("mac-a", "mac-b", "mac-c"):
        rows.extend(read_mac(ROOT/name))
    for spec in sys.argv[1:]:
        path, name = spec.split("=",1)
        rows.extend(read_quest(Path(path),name))
    with (ROOT / "pacing.jsonl").open("w") as stream:
        for row in rows:
            stream.write(json.dumps(row,separators=(",",":"))+"\n")
