"""Score and archive completed Ward batches, with one normalized JSONL row per rung."""
import gzip
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
WARMUP_SECONDS = 5
SCORER = Path(__file__).with_name("join-ward-ladder.py")
PACES = ROOT / "pacing.jsonl"
ROUTE = "http://127.0.0.1:60612"


def raw_copy(source, dest):
    raw = source.read_bytes()
    dest.write_bytes(gzip.compress(raw, mtime=0))
    return hashlib.sha256(raw).hexdigest()


def run_rows(batch):
    scored = subprocess.run([sys.executable, str(SCORER), str(batch), str(WARMUP_SECONDS)],
                            text=True, stdout=subprocess.PIPE, check=False)
    if not scored.stdout.strip():
        raise RuntimeError(f"No scorer output for {batch}")
    for score in json.loads(scored.stdout)["rungs"]:
        run = batch / score["rung"]
        receipt = json.loads((run / "result.json").read_text())
        run_id = receipt["id"]
        archive = ROOT / "runs" / run_id
        archive.mkdir(parents=True, exist_ok=True)
        trace = {name: raw_copy(run / name, archive / (name + ".gz"))
                 for name in ("producer.jsonl", "result.json") if (run / name).exists()}
        logs = (run / "ward-producer.stdout.log").read_text(errors="replace") if (
            run / "ward-producer.stdout.log").is_file() else ""
        safe = [line for line in logs.splitlines() if line.startswith(("ward-transport ", "ward-vt ", "ward-encode "))]
        encode = sorted(float(x) for x in re.findall(r"later_eye_ms=(\d+(?:\.\d+)?)", logs))
        if encode:
            score.setdefault("timing", {})["nativeLaterEyeEncode"] = {
                "n": len(encode), "p50Ms": encode[len(encode)//2],
                "p95Ms": encode[min(len(encode)-1,int(len(encode)*.95))],
                "p99Ms": encode[min(len(encode)-1,int(len(encode)*.99))], "maxMs": encode[-1]}
        if safe:
            (archive / "transport.txt").write_text("\n".join(safe) + "\n")
        stderr = run / "sender.stderr.log"
        if stderr.is_file():
            diagnostics = [
                line for line in stderr.read_text(errors="replace").splitlines()
                if re.search(r"readback seq \d+: gl.readPixels glError", line)
            ][:10]
            if diagnostics:
                (archive / "capture-errors.txt").write_text("\n".join(diagnostics) + "\n")
        producer_summary = None
        selection = batch / "trial-settings.json"
        settings = json.loads(selection.read_text()) if selection.is_file() else {}
        settings.update(receipt.get("config") or {})
        settings.update(captureBackend=None, fixedSourceOrigin=ROUTE)
        candidate = re.search(r"\"capture\":\"([^\"]+)", (run / "producer.jsonl").read_text()
                              if (run / "producer.jsonl").is_file() else "")
        if candidate:
            settings["captureBackend"] = candidate[1]
        elif (receipt.get("liveDetails") or {}).get("receiptN", 0):
            settings["captureBackend"] = settings.get("captureRequested")
        cap = re.search(r"ward-vt eye=0 hard-window=0.04s bytes=(\d+) .* exact=1", logs)
        if cap:
            settings["videoToolboxLimit"] = {"bytesPerEye": int(cap[1]), "windowSeconds": 0.04}
        native_rows = (run / "producer.jsonl").read_text().splitlines() if (
            run / "producer.jsonl").is_file() else []
        for line in reversed(native_rows):
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if row.get("ev") == "summary":
                producer_summary = row
                break
        if receipt.get("error"):
            validity = "harness-error"
        elif score.get("counts", {}).get("receiptN", 0):
            validity = "physical-observation"
        else:
            validity = "no-media"
        yield {
            "id": run_id, "stage": "live-ward-pose-ladder", "validity": validity,
            "provisionalDiagnostic": True, "transportQualification": "PENDING_DEDICATED_LINK",
            "settings": settings, "route": receipt.get("route"),
            "metrics": score, "native": producer_summary, "cleanup": {
                "tabClosed": receipt.get("closed"), "proximityRestoreRc": (receipt.get("restore") or {}).get("rc")},
            "archive": str(archive.relative_to(ROOT)), "sourceTraceSha256": trace,
        }


if __name__ == "__main__":
    rows = [row for arg in sys.argv[1:] for row in run_rows(Path(arg))]
    with PACES.open("w") as report:
        for row in rows:
            report.write(json.dumps(row, separators=(",", ":")) + "\n")
