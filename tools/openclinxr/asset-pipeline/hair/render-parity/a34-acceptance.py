#!/usr/bin/env python3
"""A34 acceptance: exits nonzero if any REQUIRED gate fails.

Required (per A34 brief ACCEPTANCE): B2 independent matched GPU OD (per actor
and direction), physical density agreement, secondary transport agreement
(injected power, energy balance, boundary agreement), G2 both actors,
preserved Stage A registration, both nurse crown gates, analytic reference
fixtures, and negative controls that must visibly break agreement.
G3/encounter quality is reported separately and does not affect the exit code.

Usage: a34-acceptance.py EVIDENCE_DIR(r34)   (reads measure-a34.json,
od-diagnostic-a34.json, gpu-od-probe.json, secondary-diagnostic-a34.json)
Writes acceptance-a34.json. Exit 0 iff every required gate passes.
"""
import json
import pathlib
import sys


def _med_p95_ok(rec, med_limit=0.05, p95_limit=0.20):
    return rec["medianAbsErr"] <= med_limit and rec["p95AbsErr"] <= p95_limit


def evaluate(measure, od, gpu, sec):
    """Pure gate evaluation over the four machine-readable artifacts."""
    gates = {}

    def add(name, ok, detail):
        gates[name] = {"pass": bool(ok), "detail": detail}

    # --- fixtures (independent reference correctness) ---
    fx = od["fixtures"]
    add("fixtures.constant", fx["constant"]["pass"], fx["constant"])
    add("fixtures.linearGradient", fx["linearGradient"]["pass"], fx["linearGradient"])
    sc = fx["singleCellAndBoundary"]
    add("fixtures.singleCellAndBoundary", all(v["pass"] for v in sc.values()), sc)

    for slug in ("nurse", "robert"):
        a_od = od[slug]
        a_gpu = gpu[slug]
        # --- B2 GPU correspondence (required table) ---
        for ci in range(4):
            d = f"cluster{ci}"
            add(f"b2gpu.{slug}.{d}.harnessVsRef", _med_p95_ok(a_gpu["perDir"][d]["harnessGpuVsRef"]),
                a_gpu["perDir"][d]["harnessGpuVsRef"])
            add(f"b2gpu.{slug}.{d}.runtimeVsRef", _med_p95_ok(a_gpu["perDir"][d]["runtimeGpuVsRef"]),
                a_gpu["perDir"][d]["runtimeGpuVsRef"])
            add(f"b2gpu.{slug}.{d}.harnessVsRuntime", _med_p95_ok(a_gpu["perDir"][d]["harnessGpuVsRuntimeGpu"]),
                a_gpu["perDir"][d]["harnessGpuVsRuntimeGpu"])
            add(f"b2gpu.{slug}.{d}.finite", a_gpu["perDir"][d]["finite"], None)
        # GPU negative must visibly break agreement.
        neg_gpu = a_gpu["negativeDisplacedOriginGpuCluster0"]
        add(f"b2gpu.{slug}.negativeDisplacedOriginDetected",
            neg_gpu["medianAbsErr"] > 0.05, neg_gpu)
        # --- B2 CPU density / integrals / truncation ---
        can = a_od["canonical"]
        rt = a_od["runtimeFrameBake"]
        int_err_can = abs(can["depositedWeight"] - can["intendedIntegralM2"]) / can["intendedIntegralM2"]
        add(f"b2density.{slug}.integralErrorCanonical",
            int_err_can <= 0.001, {"relErr": int_err_can})
        add(f"b2density.{slug}.runtimeCanonicalIntegralDiff",
            rt["integralRelDiffVsCanonicalDeposited"] <= 0.005,
            {"relDiff": rt["integralRelDiffVsCanonicalDeposited"]})
        add(f"b2density.{slug}.lostOrClampedZero",
            can["escapedWeight"] == 0 and rt["densityRawStats"]["escapedWeight"] == 0,
            {"canonicalEscaped": can["escapedWeight"],
             "runtimeEscaped": rt["densityRawStats"]["escapedWeight"]})
        vox = a_od["voxelwise"]
        add(f"b2density.{slug}.matchedGrid",
            vox["sameDims"] and vox["sameCell"] and max(vox["minDeltaM"]) < 1e-6,
            {"sameDims": vox["sameDims"], "sameCell": vox["sameCell"], "minDeltaM": vox["minDeltaM"]})
        add(f"b2density.{slug}.voxelRelL1",
            vox["relL1"] is not None and vox["relL1"] <= 0.005, {"relL1": vox["relL1"]})
        trunc_ok = True
        trunc_detail = {}
        for ci in range(4):
            pd = a_od["perDir"][f"cluster{ci}"]
            trunc_ok = trunc_ok and pd["truncated"]["harness"] == 0 and pd["truncated"]["runtime"] == 0 \
                and pd["maxStepsRequired"]["harness"] <= 512 and pd["maxStepsRequired"]["runtime"] <= 512 \
                and pd["glsl512Ok"]
            trunc_detail[f"cluster{ci}"] = {"truncated": pd["truncated"], "maxSteps": pd["maxStepsRequired"]}
        add(f"b2density.{slug}.noTruncatedRays", trunc_ok, trunc_detail)
        # CPU negatives must visibly break agreement (median error > P95 gate).
        negs = a_od["negatives"]["cluster0"]
        for name, rec in negs.items():
            add(f"b2negative.{slug}.{name}Detected", rec["medianAbsErr"] > 0.20, rec)
        # --- Secondary agreement ---
        s = sec[slug]
        add(f"secondary.{slug}.injectedPowerWithin1pct",
            s["injected"]["maxRelDiff"] <= 0.01, s["injected"])
        add(f"secondary.{slug}.energyImbalanceWithin1pct",
            max(s["energyImbalanceRel"]["maxHarness"], s["energyImbalanceRel"]["maxRuntime"]) <= 0.01,
            s["energyImbalanceRel"])
        bnd = s["boundary"]
        bmax = max(abs(v) for ax in bnd["perAxis"].values() for v in ax["harness"])
        add(f"secondary.{slug}.boundaryAgreement",
            bnd["maxAbsDiff"] <= 0.01 * max(bmax, 1e-30),
            {"maxAbsDiff": bnd["maxAbsDiff"], "maxBoundaryMagnitude": bmax})
        cv = s["cpuVoxelwise"]
        add(f"secondary.{slug}.cpuIndirectFieldAgreement",
            cv["indirectRelL1"] is not None and cv["indirectRelL1"] <= 0.01
            and cv["uncollidedRelL1"] is not None and cv["uncollidedRelL1"] <= 0.01,
            {"indirectRelL1": cv["indirectRelL1"], "uncollidedRelL1": cv["uncollidedRelL1"]})
        add(f"secondary.{slug}.clusterAssignmentsIdentical",
            s["clusterAssignmentIdentity"].get("identical") is True,
            {k: s["clusterAssignmentIdentity"].get(k) for k in ("count", "agree", "disagree")})
        add(f"secondary.{slug}.frameSignaturesMatchReadbacks",
            s["clusterAssignmentIdentity"].get("frameSignatureHarnessReadbackMatches") is True
            and s["clusterAssignmentIdentity"].get("frameSignatureRuntimeMatches") is True, None)
        # --- G2 + registration ---
        add(f"g2.{slug}", measure["G2GatePass"][slug], measure["G2"][slug]["combined"])
        add(f"registration.{slug}", measure["registration"][slug]["gatePass"],
            {"landmarks": measure["registration"][slug]["landmarksIndependent"],
             "coverage": measure["registration"][slug]["coverageHarnessVsRuntime"]})
        # Additive reconstruction sanity (direct+secondary == combined, linear).
        add_rec = measure["modePhotometry"][slug]["additiveReconstruction"]
        add(f"additive.{slug}",
            all(abs(add_rec[w]["Y"]["relDiff"]) <= 0.01 for w in ("harness", "runtime")),
            {w: add_rec[w]["Y"] for w in ("harness", "runtime")})

    # --- Crown gates (both pigments) ---
    add("crown.original", measure["crownGate"]["original"]["pass"], measure["crownGate"]["original"])
    add("crown.dark", measure["crownGate"]["dark"]["pass"], measure["crownGate"]["dark"])
    add("registration.stageA", measure["stageARegistrationPass"], None)

    required_pass = all(g["pass"] for g in gates.values())
    # G3 reported separately (not required for the exit code).
    g3 = {}
    for slug in ("nurse", "robert"):
        for who in ("harness", "runtime"):
            key = f"{slug}-{who}VsCyclesStudio"
            entry = measure["G3"][key]
            ratio = entry["denseVsCycles"]["otherMeanY"] / max(entry["denseVsCycles"]["refMeanY"], 1e-12)
            g3[key] = {
                "aggregatePass": measure["G3GatePass"][key],
                "ratioY": ratio,
                "displayMedian": entry["displayMedianAbsDiffDense"],
                "regions": {rn: {"ratioY": r.get("ratioY"), "harnessVsRuntimeDisplayMedian":
                                  entry["regionalHarnessVsRuntimeDisplayMedian"].get(rn)}
                            for rn, r in entry["regions"].items()},
                "denseBlackFracBelow2": entry["denseBlackFracBelow2"],
                "denseReferenceLeakage": entry["denseReferenceLeakage"],
            }
    clinic_black = {}
    for slug in ("nurse", "robert"):
        for label in ("final", "finalDark"):
            rec = measure["clinicVariants"][slug].get(label)
            if rec:
                clinic_black[f"{slug}.{label}"] = {
                    "medianY": rec["medianY"], "fracBelow2": rec["fracBelow2"],
                    "fracAbove205": rec["fracAbove205"]}
    return {
        "requiredPass": required_pass,
        "gates": gates,
        "g3ReportedSeparately": g3,
        "clinicDenseBlackWhite": clinic_black,
    }


def main() -> int:
    E = pathlib.Path(sys.argv[1])
    measure = json.loads((E / "measure-a34.json").read_text())
    od = json.loads((E / "od-diagnostic-a34.json").read_text())
    gpu = json.loads((E / "gpu-od-probe.json").read_text())
    sec = json.loads((E / "secondary-diagnostic-a34.json").read_text())
    out = evaluate(measure, od, gpu, sec)
    (E / "acceptance-a34.json").write_text(json.dumps(out, indent=1) + "\n")
    failed = [n for n, g in out["gates"].items() if not g["pass"]]
    print("REQUIRED PASS" if out["requiredPass"] else "REQUIRED FAIL")
    for n in failed:
        print("FAIL", n)
    print("failed count:", len(failed), "of", len(out["gates"]))
    return 0 if out["requiredPass"] else 1


if __name__ == "__main__":
    sys.exit(main())
