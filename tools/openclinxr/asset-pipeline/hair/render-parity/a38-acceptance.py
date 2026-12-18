#!/usr/bin/env python3
"""A38 acceptance: separate numerical / component / combined /
preservation / retained-production verdicts. Missing mandatory evidence
fails closed (verdicts false, exit nonzero) rather than passing silently.

Usage: a38-acceptance.py STORE_ROOT REPO_ROOT EVIDENCE_DIR(r38)
Writes EVIDENCE_DIR/acceptance-a38.json; exit 0 iff numerical+preservation
gates pass (component/combined reported independently either way).
"""
import importlib.util
import json
import pathlib
import sys

STORE = pathlib.Path(sys.argv[1]); ROOT = pathlib.Path(sys.argv[2]); E = pathlib.Path(sys.argv[3])
spec = importlib.util.spec_from_file_location("a38fe", ROOT / "tools/openclinxr/asset-pipeline/hair/render-parity/a38-first-event.py")
FE = importlib.util.module_from_spec(spec); spec.loader.exec_module(FE)


def load(name):
    p = E / name
    assert p.exists() and p.stat().st_size > 0, f"MISSING mandatory evidence {p}"
    return json.load(open(p))


def region_pass(comp, ratio_key, rgb_key, disp_key):
    ratio = comp.get(ratio_key)
    rgb = comp.get(rgb_key) or {}
    disp = comp.get(disp_key)
    return bool(ratio is not None and 0.80 <= ratio <= 1.25
                and all(v is not None and abs(v - 1.0) <= 0.25 for v in rgb.values())
                and disp is not None and disp <= 15)


def main():
    measure = load("measure-a38.json")
    first = load("first-event-a38.json")
    integrals = load("projected-integrals-a38.json")
    gpu = load("gpu-od-probe-a38.json")
    clinic = load("clinic-measure-a38.json")
    out = {}
    # ---- numerical verdict ----
    lead = measure.get("leadReproduction", {}).get("V0harnessVsLead", {})
    lead_ok = bool(lead) and all(v.get("withinTol") for v in lead.values() if isinstance(v, dict))
    hist = measure.get("historicalDirectR30", {})
    hist_ok = all(r.get("withinTol0001") for s in hist.values() for r in s.values())
    int_ok = all(a.get("ratiosWithinTol0001") for a in integrals.get("actors", {}).values())
    gpu_ok = bool(gpu.get("allPass"))
    gpu_gates = {}
    for slug in ("nurse", "robert"):
        per = (gpu.get(slug) or {}).get("perDir", {})
        gpu_gates[slug] = {
            "maxMedian": max((d["harnessGpuVsRef"]["medianAbsErr"] for d in per.values()), default=None),
            "maxP95": max((d["harnessGpuVsRef"]["p95AbsErr"] for d in per.values()), default=None),
            "runtimeMaxMedian": max((d["runtimeGpuVsRef"]["medianAbsErr"] for d in per.values()), default=None),
            "runtimeMaxP95": max((d["runtimeGpuVsRef"]["p95AbsErr"] for d in per.values()), default=None),
            "truncatedTotal": sum(d["truncatedRays"]["harness"]["count"] + d["truncatedRays"]["runtime"]["count"] for d in per.values()),
            "negativePermutationMedians": [round(d["negativeChannelPermutationHarnessVsRef"]["medianAbsErr"], 4) for d in per.values()],
        }
    out["numerical"] = {"leadReproductionWithinTol": lead_ok, "historicalDirectWithinTol": hist_ok,
                        "projectedIntegralsWithinTol": int_ok, "gpuOdAllPass": gpu_ok,
                        "gpuGates": gpu_gates, "pass": bool(lead_ok and hist_ok and int_ok and gpu_ok)}
    # ---- per-config component/combined ----
    configs = {}
    for config in ("V0", "V1"):
        configs[config] = {}
        for slug in ("nurse", "robert"):
            for consumer in ("harness", "runtime"):
                entry = ((measure.get("configs", {}).get(config, {}).get(slug, {}) or {}).get(consumer, {}))
                if "regions" not in entry:
                    configs[config][f"{slug}-{consumer}"] = {"missing": True}
                    continue
                regs = {}
                for rn, comp in entry["regions"].items():
                    regs[rn] = {
                        "directRatio": comp.get("directRatio"), "secondaryRatio": comp.get("secondaryRatio"),
                        "combinedRatio": comp.get("combinedRatio"),
                        "directDeficitShare": comp.get("directShareOfCombinedDeficit"),
                        "secondaryDeficitShare": comp.get("secondaryShareOfCombinedDeficit"),
                        "additivityResidualY": comp.get("additivityResidualY"),
                        "componentDirectG3Like": region_pass(comp, "directRatio", "directRgbRatio", "displayMedianDirectVsFirst"),
                        "componentSecondaryG3Like": region_pass(comp, "secondaryRatio", "secondaryRgbRatio", "displayMedianSecondaryVsCsecondary"),
                        "combinedRegionG3Like": region_pass(comp, "combinedRatio", "combinedRgbRatio", "displayMedianCombinedVsFull"),
                        "displayDirect": comp.get("displayMedianDirectVsFirst"),
                        "displaySecondary": comp.get("displayMedianSecondaryVsCsecondary"),
                        "displayCombined": comp.get("displayMedianCombinedVsFull"),
                    }
                agg = entry.get("aggregateCombinedVsCycles", {})
                agg_ratio = None
                dense = agg.get("dense") or {}
                if dense.get("refMeanY"):
                    agg_ratio = dense["otherMeanY"] / dense["refMeanY"]
                configs[config][f"{slug}-{consumer}"] = {
                    "regions": regs, "aggregateRatioY": agg_ratio,
                    "aggregateDisplay": agg.get("displayMedianVsCycles"),
                    "coverageVsCycles": (agg.get("coverage") or {}),
                }
    out["configs"] = configs
    # G2
    out["G2"] = {}
    for config in ("V0", "V1"):
        out["G2"][config] = {}
        for slug in ("nurse", "robert"):
            g = (measure.get("G2", {}).get(config, {}).get(slug, {}))
            if "relDiffY" not in g:
                out["G2"][config][slug] = {"missing": True}
                continue
            out["G2"][config][slug] = {
                "relDiffY": g.get("relDiffY"), "displayMedian": g.get("displayMedianAbsDiffDense"),
                "rgbRelErr": {c: (g.get("rgb", {}).get(c, {}) or {}).get("relErr") for c in "RGB"},
                "coverage": g.get("coverageHarnessVsRuntime"),
                "pass": bool(abs(g.get("relDiffY", 9)) <= 0.05 and (g.get("displayMedianAbsDiffDense") or 99) <= 5
                             and all(abs((g.get("rgb", {}).get(c, {}) or {}).get("relErr", 9)) <= 0.05 for c in "RGB")),
            }
    # ---- decision rule ----
    recovery = {}
    for slug, rn in (("nurse", "upper"), ("robert", "whorl")):
        rec = {}
        for consumer in ("harness", "runtime"):
            v0 = configs["V0"][f"{slug}-{consumer}"].get("regions", {}).get(rn, {})
            v1 = configs["V1"][f"{slug}-{consumer}"].get("regions", {}).get(rn, {})
            # recover Y values from measure directly
            m0 = measure["configs"]["V0"][slug][consumer]["regions"][rn]
            try:
                m1 = measure["configs"]["V1"][slug][consumer]["regions"][rn]
                rec[consumer] = FE.direct_deficit_recovery(m0["CfirstY"], m0["TdirectY"], m1["TdirectY"])
                rec[consumer + "_V0directY"] = m0["TdirectY"]; rec[consumer + "_V1directY"] = m1["TdirectY"]
                rec[consumer + "_CfirstY"] = m0["CfirstY"]
            except Exception as e:
                rec[consumer] = {"error": str(e)}
        recovery[f"{slug}-{rn}"] = rec
    # other-region improvement: direct ratio closer to 1 in V1 than V0 (both consumers)
    other_improve = {}
    for slug, rn in (("nurse", "hanging"), ("robert", "lower")):
        vals = []
        for consumer in ("harness", "runtime"):
            try:
                r0 = configs["V0"][f"{slug}-{consumer}"]["regions"][rn]["directRatio"]
                r1 = configs["V1"][f"{slug}-{consumer}"]["regions"][rn]["directRatio"]
                vals.append(bool(abs(r1 - 1) < abs(r0 - 1)))
            except Exception:
                vals.append(False)
        other_improve[f"{slug}-{rn}"] = {"bothConsumersImprove": bool(all(vals)), "perConsumer": vals}
    # preservation: every V0 combined-region G3-like pass still passes in V1; robert aggregate preserved
    preserv = {"regions": {}, "pass": True}
    for slug in ("nurse", "robert"):
        for consumer in ("harness", "runtime"):
            for rn in ("upper", "hanging") if slug == "nurse" else ("whorl", "lower"):
                k = f"{slug}-{consumer}"
                v0pass = configs["V0"][k].get("regions", {}).get(rn, {}).get("combinedRegionG3Like")
                v1pass = configs["V1"][k].get("regions", {}).get(rn, {}).get("combinedRegionG3Like")
                kept = bool(v1pass) if v0pass else None
                preserv["regions"][f"{k}-{rn}"] = {"V0pass": v0pass, "V1pass": v1pass, "preserved": kept}
                if v0pass and not v1pass:
                    preserv["pass"] = False
    for consumer in ("harness", "runtime"):
        k = f"robert-{consumer}"
        a0 = configs["V0"][k].get("aggregateRatioY"); a1 = configs["V1"][k].get("aggregateRatioY")
        ok = bool(a0 and a1 and 0.80 <= a1 <= 1.25)
        preserv["regions"][f"{k}-aggregate"] = {"V0ratio": a0, "V1ratio": a1, "preserved": ok}
        if not ok:
            preserv["pass"] = False
    # secondary invariance: texture-level handled in RESULT (hashes from evidence readbacks);
    # here numeric: V0 vs V1 secondary-only region Y should be identical (same single10 field).
    sec_inv = {}
    for slug, rn in (("nurse", "upper"), ("nurse", "hanging"), ("robert", "whorl"), ("robert", "lower")):
        vals = {}
        for consumer in ("harness", "runtime"):
            try:
                y0 = measure["configs"]["V0"][slug][consumer]["regions"][rn]["TsecondaryY"]
                y1 = measure["configs"]["V1"][slug][consumer]["regions"][rn]["TsecondaryY"]
                vals[consumer] = {"V0secY": y0, "V1secY": y1, "relDiff": abs(y1 - y0) / max(y0, 1e-12)}
            except Exception as e:
                vals[consumer] = {"error": str(e)}
        sec_inv[f"{slug}-{rn}"] = vals
    rec_ok = bool(recovery.get("nurse-upper", {}).get("harness", 0) and recovery["nurse-upper"]["harness"] >= 0.25
                  and recovery.get("robert-whorl", {}).get("harness", 0) and recovery["robert-whorl"]["harness"] >= 0.25)
    other_ok = bool(other_improve) and all(v["bothConsumersImprove"] for v in other_improve.values())
    out["decisionNumeric"] = {
        "directDeficitRecovery": recovery,
        "primaryRegionsRecoverAtLeast25pctHarness": rec_ok,
        "otherRegionsImproveBothConsumers": other_ok,
        "otherRegions": other_improve,
        "preservation": preserv,
        "secondaryInvarianceNumeric": sec_inv,
        "numericPass": bool(rec_ok and other_ok and preserv["pass"]),
    }
    # ---- clinic / retained production ----
    crown = clinic.get("nurseCrown", {})
    enc = clinic.get("encounters", {})
    def crown_gate(label):
        # Brief gate on the crown box (y327:423,x540:700) P95/bin8 — the
        # estimator behind the lead ladder values (single10 2.05418/.07013).
        # Strips reported alongside for transparency.
        c = crown.get(label, {})
        return {"p95": c.get("p95AbsRowDiff"), "maxStripP95": c.get("maxStripP95"),
                "bin8": c.get("bin8Amplitude"), "maxStripBin8": c.get("maxStripBin8"),
                "passOriginalGate": bool(c.get("p95AbsRowDiff") is not None and c["p95AbsRowDiff"] <= 1.50 and (c.get("bin8Amplitude") or 9) <= 0.40)}
    out["clinic"] = {
        "nurseOriginalA38scalar": crown_gate("A38scalar-original"),
        "nurseOriginalA35": crown_gate("A35-original"),
        "nurseDarkA38scalar": {"p95": crown.get("A38scalar-dark", {}).get("p95AbsRowDiff"),
                               "bin8": crown.get("A38scalar-dark", {}).get("bin8Amplitude"),
                               "maxStripP95": crown.get("A38scalar-dark", {}).get("maxStripP95"),
                               "maxStripBin8": crown.get("A38scalar-dark", {}).get("maxStripBin8"),
                               "passDarkGate": bool((crown.get("A38scalar-dark", {}).get("p95AbsRowDiff") or 99) <= 3.75 and (crown.get("A38scalar-dark", {}).get("bin8Amplitude") or 9) <= 0.70)},
        "encountersA38scalar": {slug: {gen: {"origBelow2": v["original"]["fracBelow2"], "darkBelow2": v["dark"]["fracBelow2"],
                                             "origAbove205": v["original"]["fracAbove205"]} for gen, v in enc.get(slug, {}).items()} for slug in enc},
        "robertNapeBand": clinic.get("robertNapeBand"),
        "scalarNativeIdenticalToA35Png": bool(crown.get("A38scalar-original", {}).get("sha256")
                                              and crown.get("A38scalar-original", {}).get("sha256") == crown.get("A35-original", {}).get("sha256")),
    }
    out["verdicts"] = {
        "numerical": out["numerical"]["pass"],
        "decisionNumeric": out["decisionNumeric"]["numericPass"],
        "preservation": preserv["pass"],
        "componentG3LikeV1": {k: {rn: r.get("componentDirectG3Like") for rn, r in v.get("regions", {}).items()} for k, v in configs["V1"].items() if isinstance(v, dict)},
        "combinedG3LikeV1": {k: {rn: r.get("combinedRegionG3Like") for rn, r in v.get("regions", {}).items()} for k, v in configs["V1"].items() if isinstance(v, dict)},
        "retainedProductionUnchangedThisRound": True,
        "note": "Production default remains scalar direct + single10 secondary regardless of V1 verdict (brief: keep production unchanged this round; experimental mode retained only). Visible-improvement judgement is recorded in RESULT.md from the sheets.",
    }
    p = E / "acceptance-a38.json"
    p.write_text(json.dumps(out, indent=1) + "\n")
    print("WROTE", p)
    print(json.dumps(out["verdicts"], indent=1)[:2000])
    print("recovery", json.dumps(recovery)[:800])
    ok = out["numerical"]["pass"] and preserv["pass"]
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
