"""H3 calls for one route: optional case portrait (route B), then one edit call per unit.

Run:  generate.py --run <run> --route A|B
      python3 -m provider.generate --run <run> --route D --step turnaround|edits
      python3 -m provider.generate --run <run> --route D --pick-turnaround <sha>   (records the orchestrator's grade)

Route D (analogy): `turnaround` makes the target T-pose front|back sheet (text-to-image, n=2)
and stops; the orchestrator grades it and records a pick; `edits` refuses without that pick,
then sends per unit: exemplar crop, guide, exemplar turnaround (the control skin rendered by
render_skin.py --turnaround into turnaround/), target turnaround.

Reads plan.json (phenotype, sex, n, resolution, maxUsd) and regions/regions.json.
Spend is summed over every call in the run (usage.cost, or the list-price estimate when the
provider omits it); a call is not sent when spend plus that call's worst case would exceed
maxUsd. A refused or failed unit is recorded and
keeps CC0 pixels downstream; it is never retried with a different prompt.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from provider import openrouter_images as OR
from provider import prompts
from lib import skinlib as L

PORTRAIT_N = 2
TURNAROUND_N = 2
D_REF_LONG = 1024        # crop and guide, long side
D_TURN_SIZE = (1536, 768)
FLAT_LIGHT_MAX_DL = 8.0


def call_cost(rec: dict, run: Path) -> float:
    """usage.cost when the provider reports it; otherwise the list-price estimate from the
    decoded output sizes and the reference count (references at the measured tokens per reference)."""
    u = rec.get("usage") or {}
    if u.get("cost") is not None:
        return float(u["cost"])
    out = 0
    for sha in rec.get("images", []):
        meta = run / "candidates" / f"{sha}.json"
        w, h = json.loads(meta.read_text())["size"] if meta.exists() else (2048, 2048)
        out += OR.image_tokens(w, h)
    refs = len(rec.get("request", {}).get("input_references", []))
    n_out = max(1, len(rec.get("images", [])))
    return out * OR.USD_PER_OUTPUT_TOKEN + n_out * refs * OR.TOKENS_PER_REFERENCE * OR.USD_PER_INPUT_TOKEN


def spent(run: Path) -> float:
    return sum(call_cost(json.loads(p.read_text()), run) for p in (run / "calls").glob("*.json"))


def worst_call(n: int, refs: int, resolution: str = "1K") -> float:
    side = {"1K": 1024, "2K": 2048, "4K": 4096}[resolution]
    t = OR.image_tokens(side, side)
    # Prompt tokens (references) are billed once per output image (round 1, 2026-11-20).
    return n * (t * OR.USD_PER_OUTPUT_TOKEN + refs * OR.TOKENS_PER_REFERENCE * OR.USD_PER_INPUT_TOKEN)


def flat_light_dl(png: Path) -> float:
    """Left/right L* difference over a central face box (40% wide, 15-55% high)."""
    rgb = L.read_rgb(png)
    h, w = rgb.shape[:2]
    box = L.to_lab(rgb[int(0.15 * h):int(0.55 * h), int(0.30 * w):int(0.70 * w)])[..., 0]
    half = box.shape[1] // 2
    return float(abs(box[:, :half].mean() - box[:, half:].mean()))


def portrait(run: Path, plan: dict, transport) -> Path | None:
    body = OR.build_request(prompts.portrait_prompt(plan["phenotype"], plan["sex"]), [],
                            n=PORTRAIT_N, resolution=plan["resolution"], aspect="3:4")
    rec = OR.generate(body, transport, run, call_id="B-portrait", route="B", unit="portrait")
    rows = [{"sha": s, "dL": round(flat_light_dl(run / "candidates" / f"{s}.png"), 3)} for s in rec["images"]]
    pick = next((r["sha"] for r in rows if r["dL"] < FLAT_LIGHT_MAX_DL), None)
    L.write_json(run / "portrait" / "portrait-pick.json",
                 {"candidates": rows, "pick": pick, "rule": f"dL < {FLAT_LIGHT_MAX_DL}", "status": rec["status"]})
    return None if pick is None else run / "candidates" / f"{pick}.png"


def selected_units(plan: dict, regions: dict) -> list[dict]:
    want = plan.get("units")
    rows = [r for r in regions["regions"] if not want or r["id"] in want]
    missing = sorted(set(want or []) - {r["id"] for r in rows})
    if missing:
        raise SystemExit(f"generate: plan units not in regions.json: {missing}")
    return rows


def png_fit(path: Path, size_wh: tuple[int, int] | None = None, long_side: int | None = None) -> bytes:
    """Resize (INTER_AREA) to size_wh, or to long_side keeping aspect; PNG bytes."""
    import cv2
    rgb = L.read_rgb(path)
    h, w = rgb.shape[:2]
    if size_wh is None:
        k = long_side / max(w, h)
        size_wh = (max(1, round(w * k)), max(1, round(h * k)))
    small = np.clip(L.resize(rgb, size_wh, cv2.INTER_AREA), 0, 1)
    ok, buf = cv2.imencode(".png", (np.round(small[..., ::-1] * 255)).astype(np.uint8))
    assert ok
    return buf.tobytes()


def exemplar_turnaround(run: Path) -> bytes:
    d = run / "turnaround"
    front, back = d / "control-tpose_front.png", d / "control-tpose_back.png"
    if not (front.exists() and back.exists()):
        raise SystemExit(f"generate: route D needs {front} and {back} (render_skin.py --turnaround)")
    sheet = np.hstack([L.read_rgb(front), L.read_rgb(back)])
    L.write_png(d / "exemplar-turnaround.png", sheet)
    return png_fit(d / "exemplar-turnaround.png", D_TURN_SIZE)


def turnaround(run: Path, plan: dict, transport) -> dict:
    if plan.get("turnaroundWear", "underwear") != "underwear":
        raise SystemExit(f"generate: turnaroundWear {plan['turnaroundWear']!r} is not allowed (underwear only)")
    body = OR.build_request(prompts.turnaround_prompt(plan["phenotype"], plan["sex"]), [],
                            n=TURNAROUND_N, resolution=plan["resolution"], aspect="2:1")
    k = len(list((run / "calls").glob("D-turnaround*.json"))) if (run / "calls").exists() else 0
    call_id = "D-turnaround" if k == 0 else f"D-turnaround-{k + 1}"
    rec = OR.generate(body, transport, run, call_id=call_id, route="D", unit="turnaround")
    path = run / "turnaround" / "turnaround-pick.json"
    previous = []
    if path.exists():
        old = json.loads(path.read_text())
        previous = old.pop("previous", []) + [old]
    L.write_json(path, {"callId": call_id, "candidates": rec["images"], "pick": None, "status": rec["status"],
                        "rule": "orchestrator grade at native resolution, recorded with --pick-turnaround",
                        "previous": previous})
    return {"route": "D", "step": "turnaround", "status": rec["status"], "candidates": rec["images"],
            "spentUsd": round(spent(run), 4)}


def pick_turnaround(run: Path, sha: str) -> dict:
    path = run / "turnaround" / "turnaround-pick.json"
    rec = json.loads(path.read_text())
    if sha not in rec["candidates"]:
        raise SystemExit(f"generate: {sha} is not a D-turnaround candidate")
    rec.update({"pick": sha, "pickedBy": "orchestrator grade"})
    L.write_json(path, rec)
    return {"route": "D", "step": "pick", "pick": sha}


def run_analogy(run: Path, transport) -> dict:
    plan = json.loads((run / "plan.json").read_text())
    regions = json.loads((run / "regions" / "regions.json").read_text())
    pick = json.loads((run / "turnaround" / "turnaround-pick.json").read_text()).get("pick")
    if pick is None:
        raise SystemExit("generate: route D edits need a graded turnaround pick (--pick-turnaround)")
    target = png_fit(run / "candidates" / f"{pick}.png", D_TURN_SIZE)
    exemplar = exemplar_turnaround(run)
    summary = {"route": "D", "step": "edits", "calls": {}, "skipped": []}
    for row in selected_units(plan, regions):
        if spent(run) + worst_call(int(plan["n"]), 4, plan["resolution"]) > float(plan["maxUsd"]):
            summary["skipped"].append(f"{row['id']}: spend cap")
            continue
        refs = [png_fit(run / "regions" / f"{row['id']}-crop.png", long_side=D_REF_LONG),
                png_fit(run / "regions" / f"{row['id']}-guide.png", long_side=D_REF_LONG),
                exemplar, target]
        text = prompts.analogy_prompt(plan["phenotype"], plan["sex"], row["region"])
        body = OR.build_request(text, refs, n=int(plan["n"]), resolution=plan["resolution"],
                                aspect=OR.nearest_aspect(*row["cropSize"]))
        rec = OR.generate(body, transport, run, call_id=f"D-{row['id']}", route="D", unit=row["id"])
        summary["calls"][row["id"]] = {"status": rec["status"], "images": len(rec["images"])}
    summary["spentUsd"] = round(spent(run), 4)
    return summary


def run_route(run: Path, route: str, transport) -> dict:
    plan = json.loads((run / "plan.json").read_text())
    regions = json.loads((run / "regions" / "regions.json").read_text())
    max_usd = float(plan["maxUsd"])
    portrait_png = None
    summary = {"route": route, "calls": {}, "skipped": []}
    if route == "B":
        if spent(run) + worst_call(PORTRAIT_N, 0, plan["resolution"]) > max_usd:
            summary["skipped"].append("portrait: spend cap")
        else:
            portrait_png = portrait(run, plan, transport)
            summary["calls"]["portrait"] = "picked" if portrait_png else "no flat-light candidate"
    for row in selected_units(plan, regions):
        if spent(run) + worst_call(int(plan["n"]), 3 if portrait_png is not None else 2, plan["resolution"]) > max_usd:
            summary["skipped"].append(f"{row['id']}: spend cap")
            continue
        refs = [(run / "regions" / f"{row['id']}-crop.png").read_bytes(),
                (run / "regions" / f"{row['id']}-guide.png").read_bytes()]
        if portrait_png is not None:
            refs.append(portrait_png.read_bytes())
        text = prompts.edit_prompt(plan["phenotype"], plan["sex"], row["region"], portrait_png is not None)
        body = OR.build_request(text, refs, n=int(plan["n"]), resolution=plan["resolution"],
                                aspect=OR.nearest_aspect(*row["cropSize"]))
        rec = OR.generate(body, transport, run, call_id=f"{route}-{row['id']}", route=route, unit=row["id"])
        summary["calls"][row["id"]] = {"status": rec["status"], "images": len(rec["images"])}
    summary["spentUsd"] = round(spent(run), 4)
    return summary


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--route", required=True, choices=["A", "B", "D"])
    ap.add_argument("--step", choices=["turnaround", "edits"])
    ap.add_argument("--pick-turnaround")
    a = ap.parse_args()
    run = Path(a.run)
    if a.route != "D":
        L.emit({"stage": "generate", **run_route(run, a.route, OR.LiveTransport())})
    elif a.pick_turnaround:
        L.emit({"stage": "generate", **pick_turnaround(run, a.pick_turnaround)})
    elif a.step == "turnaround":
        plan = json.loads((run / "plan.json").read_text())
        L.emit({"stage": "generate", **turnaround(run, plan, OR.LiveTransport())})
    elif a.step == "edits":
        L.emit({"stage": "generate", **run_analogy(run, OR.LiveTransport())})
    else:
        raise SystemExit("generate: route D needs --step turnaround|edits or --pick-turnaround")


if __name__ == "__main__":
    main()
