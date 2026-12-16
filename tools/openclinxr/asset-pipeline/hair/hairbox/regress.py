#!/usr/bin/env python3
"""Regression gate for the hair box.

Runs a fixed corpus of requests (no learning, isolated state copied from the committed playbook
and priors) and compares every metric with the committed baseline.

  python3 tools/openclinxr/asset-pipeline/hair/hairbox/regress.py                 # compare against baseline.json
  python3 tools/openclinxr/asset-pipeline/hair/hairbox/regress.py --update        # accept current results
  python3 tools/openclinxr/asset-pipeline/hair/hairbox/regress.py --only bob      # substring subset
  python3 tools/openclinxr/asset-pipeline/hair/hairbox/regress.py --extra DIR     # also run DIR/*.json cases,
                                                   # e.g. third-party avatars), compared with
                                                   # DIR/baseline.json

A case regresses when: it met all targets before and does not now; a metric that met its target
now misses it; a metric worsens past its tolerance (even while within target); or a
conformance check that passed now fails. Improvements are reported, never failures.
"""
import argparse
import glob
import json
import os
import shutil
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))
import gltf  # noqa: E402
import hairbox as hb  # noqa: E402

CORPUS = os.path.join(HERE, "corpus.json")
BASELINE = os.path.join(HERE, "baseline.json")

# Lower is better for every metric listed. Tolerance = max(abs, rel * baseline).
TOL = {
    "scalp_back": (0.015, 0.25), "scalp_top": (0.02, 0.2), "scalp_front": (0.03, 0.15),
    "rising_p99": (0.006, 0.3), "face_cover": (0.01, 0.5), "length_err": (0.02, 0.3),
    "mesh_penetration": (0.01, 0.5), "lod_pop": (0.03, 0.3), "physics_stretch": (0.005, 0.5),
    "verts_over_budget": (0.0, 0.0), "conformance_err": (0.05, 0.3), "envelope_err": (0.03, 0.25), "envelope_below_err": (0.1, 0.3),
}


def _avatar(token, tmp):
    """'@humanoid' -> the procedural test humanoid written to tmp; anything else is a path."""
    if token == "@humanoid":
        import test_hairbox
        p = os.path.join(tmp, "humanoid.glb")
        if not os.path.exists(p):
            V, F, names, J = test_hairbox.humanoid()
            gltf.write(p, V, F, names, J)
        return p
    return token


def run_cases(cases, tmp, base_dir):
    state = os.path.join(tmp, "state")
    os.makedirs(state, exist_ok=True)
    for f in ("playbook.json", "priors.json"):
        if os.path.exists(os.path.join(HERE, f)):
            shutil.copy(os.path.join(HERE, f), state)
    hb.STATE_DIR = state
    results = {}
    for c in cases:
        req = dict(c["request"])
        if req.get("avatar"):
            a = _avatar(req["avatar"], tmp)
            req["avatar"] = a if os.path.isabs(a) or a.startswith("@") else os.path.join(base_dir, a)
        if req.get("reference_envelope") and not os.path.isabs(req["reference_envelope"]):
            req["reference_envelope"] = os.path.join(base_dir, req["reference_envelope"])
        t = time.time()
        m = hb.run(req, os.path.join(tmp, c["name"]), max_iters=c.get("max_iters", 4), learn=False,
                   log=lambda *_: None)
        r = m["result"]
        results[c["name"]] = {
            "met_all_targets": r["met_all_targets"], "iterations": r["iterations_run"],
            "seconds": round(time.time() - t, 1), "open_issues": r["open_issues"],
            "metrics": {k: v for k, v in r["metrics"].items() if isinstance(v, (int, float))},
            "conformance": r.get("conformance", {}),
            "preview": os.path.join(tmp, c["name"], "preview.png"),
        }
        print(f"  {c['name']:<28} {'OK ' if r['met_all_targets'] else 'OPEN'} it={r['iterations_run']} "
              f"{results[c['name']]['seconds']:5.1f}s {r['open_issues'] or ''}")
    return results


def compare(base, cur, targets):
    regressions, improvements = [], []
    for name, c in cur.items():
        b = base.get(name)
        if not b:
            improvements.append(f"{name}: new case")
            continue
        if b["met_all_targets"] and not c["met_all_targets"]:
            regressions.append(f"{name}: no longer meets all targets ({c['open_issues']})")
        for k, (atol, rtol) in TOL.items():
            if k not in b["metrics"] or k not in c["metrics"]:
                continue
            bv, cv = b["metrics"][k], c["metrics"][k]
            tgt = targets.get(k)
            if tgt is not None and bv <= tgt < cv:
                regressions.append(f"{name}: {k} {bv:.4f} -> {cv:.4f} now misses target {tgt}")
            elif cv > bv + max(atol, rtol * abs(bv)):
                regressions.append(f"{name}: {k} worsened {bv:.4f} -> {cv:.4f}")
            elif cv < bv - max(atol, rtol * abs(bv)):
                improvements.append(f"{name}: {k} improved {bv:.4f} -> {cv:.4f}")
        for k, ok in b.get("conformance", {}).items():
            if isinstance(ok, dict) and ok.get("pass") and not c.get("conformance", {}).get(k, {}).get("pass"):
                regressions.append(f"{name}: conformance '{k}' no longer passes ({c['conformance'].get(k)})")
        if c["iterations"] > b["iterations"] + 1:
            regressions.append(f"{name}: needs {c['iterations']} iterations (was {b['iterations']})")
    for name in base:
        if name not in cur:
            pass  # subset run
    return regressions, improvements


def gate(cases, baseline_path, base_dir, update, keep):
    tmp = keep or tempfile.mkdtemp(prefix="hairbox_regress_")
    os.makedirs(tmp, exist_ok=True)
    cur = run_cases(cases, tmp, base_dir)
    base = {}
    if os.path.exists(baseline_path):
        with open(baseline_path, encoding="utf-8") as f:
            base = json.load(f)
    targets = hb._load("playbook.json", {})["targets"]
    if update:
        merged = dict(base)
        merged.update({k: {kk: vv for kk, vv in v.items() if kk != "preview"} for k, v in cur.items()})
        with open(baseline_path, "w", encoding="utf-8") as f:
            json.dump(merged, f, indent=1, sort_keys=True)
        print(f"baseline updated: {baseline_path}")
        return [], []
    reg, imp = compare(base, cur, targets)
    for line in imp:
        print("  + " + line)
    for line in reg:
        print("  REGRESSION " + line)
    print(f"  previews in {tmp}")
    return reg, imp


def accept(keep_dir, baseline_path, only=None):
    """Record the results of an already reviewed run as the baseline."""
    base = {}
    if os.path.exists(baseline_path):
        with open(baseline_path, encoding="utf-8") as f:
            base = json.load(f)
    n = 0
    for name in sorted(os.listdir(keep_dir)):
        mpath = os.path.join(keep_dir, name, "manifest.json")
        if not os.path.exists(mpath) or (only and not any(k in name for k in only.split(","))):
            continue
        with open(mpath, encoding="utf-8") as f:
            r = json.load(f)["result"]
        base[name] = {"met_all_targets": r["met_all_targets"], "iterations": r["iterations_run"],
                      "seconds": base.get(name, {}).get("seconds", 0.0), "open_issues": r["open_issues"],
                      "metrics": {k: v for k, v in r["metrics"].items() if isinstance(v, (int, float))},
                      "conformance": r.get("conformance", {})}
        n += 1
    with open(baseline_path, "w", encoding="utf-8") as f:
        json.dump(base, f, indent=1, sort_keys=True)
    print(f"accepted {n} case(s) into {baseline_path}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--update", action="store_true")
    ap.add_argument("--only", help="comma-separated substrings of case names")
    ap.add_argument("--extra")
    ap.add_argument("--keep")
    ap.add_argument("--accept", metavar="DIR",
                    help="write the baseline from a kept run's manifests (DIR from --keep) without re-running")
    args = ap.parse_args()
    if args.accept:
        accept(args.accept, BASELINE, args.only)
        if args.extra and os.path.isdir(os.path.join(args.accept, "extra")):
            accept(os.path.join(args.accept, "extra"), os.path.join(args.extra, "baseline.json"), args.only)
        return
    with open(CORPUS, encoding="utf-8") as f:
        cases = json.load(f)
    if args.only:
        keys = args.only.split(",")
        cases = [c for c in cases if any(k in c["name"] for k in keys)]
    print("corpus:")
    reg, _ = gate(cases, BASELINE, HERE, args.update, args.keep)
    if args.extra:
        extra = []
        for p in sorted(glob.glob(os.path.join(args.extra, "*.json"))):
            if os.path.basename(p) == "baseline.json":
                continue
            with open(p, encoding="utf-8") as f:
                c = json.load(f)
            if "request" not in c:
                c = {"name": os.path.splitext(os.path.basename(p))[0], "request": c}
            if not args.only or any(k in c["name"] for k in args.only.split(",")):
                extra.append(c)
        print(f"extra ({args.extra}):")
        r2, _ = gate(extra, os.path.join(args.extra, "baseline.json"), args.extra, args.update,
                     args.keep and os.path.join(args.keep, "extra"))
        reg += r2
    if reg:
        print(f"\n{len(reg)} regression(s)")
        sys.exit(1)
    print("\nno regressions")


if __name__ == "__main__":
    main()
