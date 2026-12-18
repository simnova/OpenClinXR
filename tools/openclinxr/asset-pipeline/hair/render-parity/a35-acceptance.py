#!/usr/bin/env python3
"""A35 acceptance: separate verdicts for production B2, G2, complete G3,
crown and encounter. Missing mandatory evidence fails closed (nonzero exit).

Required for exit 0: production B2 (consumer-bound probe on the FIXED
production composition, incl. angular/truncation/sample gates), the A34
double-conversion negative (broken probe must FAIL production B2 on the
nurse while its standalone fixed composition passes), density/fixtures
(A34 od-diagnostic; density code unchanged by A35), secondary agreement
(A34 secondary-diagnostic + A35 measure transport comparison), G2 both
actors, Stage A registration, and both crown gates. G3 (complete verdict:
aggregate + regions + black + historical leakage) and encounter are
reported separately and do not affect the exit code.

Usage: a35-acceptance.py EVIDENCE_DIR(r35) [R34_DIR]
Reads measure-a35.json, production-od-probe.json,
production-od-probe-broken.json in EVIDENCE_DIR and od-diagnostic-a34.json /
secondary-diagnostic-a34.json in R34_DIR (default ../r34).
Writes acceptance-a35.json. Exit 0 iff every required gate passes.
"""
import json
import pathlib
import sys


def _med_p95_ok(rec, med_limit=0.05, p95_limit=0.20):
    return rec["medianAbsErr"] <= med_limit and rec["p95AbsErr"] <= p95_limit


def evaluate(measure, probe, probe_broken, od, sec):
    """Pure gate evaluation. Raises KeyError on missing mandatory fields."""
    gates = {}

    def add(name, ok, detail):
        gates[name] = {"pass": bool(ok), "detail": detail}

    # --- fixtures + density (A34 artifacts; unchanged density code) ---
    fx = od["fixtures"]
    add("fixtures.constant", fx["constant"]["pass"], fx["constant"])
    add("fixtures.linearGradient", fx["linearGradient"]["pass"], fx["linearGradient"])
    sc = fx["singleCellAndBoundary"]
    add("fixtures.singleCellAndBoundary", all(v["pass"] for v in sc.values()), sc)
    for slug in ("nurse", "robert"):
        a_od = od[slug]
        can = a_od["canonical"]
        rt = a_od["runtimeFrameBake"]
        int_err_can = abs(can["depositedWeight"] - can["intendedIntegralM2"]) / can["intendedIntegralM2"]
        add(f"b2density.{slug}.integralErrorCanonical", int_err_can <= 0.001, {"relErr": int_err_can})
        add(f"b2density.{slug}.runtimeCanonicalIntegralDiff",
            rt["integralRelDiffVsCanonicalDeposited"] <= 0.005,
            {"relDiff": rt["integralRelDiffVsCanonicalDeposited"]})
        add(f"b2density.{slug}.lostOrClampedZero",
            can["escapedWeight"] == 0 and rt["densityRawStats"]["escapedWeight"] == 0,
            {"canonicalEscaped": can["escapedWeight"], "runtimeEscaped": rt["densityRawStats"]["escapedWeight"]})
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
        negs = a_od["negatives"]["cluster0"]
        for name, rec in negs.items():
            add(f"b2negative.{slug}.{name}Detected", rec["medianAbsErr"] > 0.20, rec)
        # --- secondary agreement (A34 diagnostic; solver/boundary unchanged) ---
        s = sec[slug]
        add(f"secondary.{slug}.injectedPowerWithin1pct", s["injected"]["maxRelDiff"] <= 0.01, s["injected"])
        add(f"secondary.{slug}.energyImbalanceWithin1pct",
            max(s["energyImbalanceRel"]["maxHarness"], s["energyImbalanceRel"]["maxRuntime"]) <= 0.01,
            s["energyImbalanceRel"])
        bnd = s["boundary"]
        bmax = max(abs(v) for ax in bnd["perAxis"].values() for v in ax["harness"])
        add(f"secondary.{slug}.boundaryAgreement", bnd["maxAbsDiff"] <= 0.01 * max(bmax, 1e-30),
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
        # --- A35 measure transport comparison (fresh captures) ---
        cmp_rec = measure["transportEnergy"][slug].get("consumerComparison", {})
        inj = cmp_rec.get("injectedRelDiffPerChannel")
        add(f"secondary35.{slug}.injectedPowerWithin1pct",
            inj is not None and max(inj) <= 0.01, {"injectedRelDiffPerChannel": inj})
        # --- G2 + registration + additive ---
        add(f"g2.{slug}", measure["G2GatePass"][slug], measure["G2"][slug]["combined"])
        add(f"registration.{slug}", measure["registration"][slug]["gatePass"],
            {"landmarks": measure["registration"][slug]["landmarksIndependent"],
             "coverage": measure["registration"][slug]["coverageHarnessVsRuntime"]})
        add_rec = measure["modePhotometry"][slug]["additiveReconstruction"]
        add(f"additive.{slug}",
            all(abs(add_rec[w]["Y"]["relDiff"]) <= 0.01 for w in ("harness", "runtime")),
            {w: add_rec[w]["Y"] for w in ("harness", "runtime")})

    # --- production B2 (fixed consumer-bound probe) + A34 negative ---
    b2_names = []
    for slug in ("nurse", "robert"):
        a_gpu = probe[slug]
        a_brk = probe_broken[slug]
        for ci in range(4):
            d = f"cluster{ci}"
            pd = a_gpu["perDir"][d]
            ang = pd["finalDirAngularErrDeg"]
            checks = {
                "harnessVsRef": _med_p95_ok(pd["harnessGpuVsRef"]),
                "runtimeVsRef": _med_p95_ok(pd["runtimeProductionVsRef"]),
                "harnessVsRuntime": _med_p95_ok(pd["harnessGpuVsRuntimeProduction"]),
                "finite": pd["finite"] is True,
                "samples": pd["n"] >= 10000,
                "angleHarness": ang["harnessFrameEntryMax"] <= 0.01,
                "angleRuntime": ang["runtimeProductionMax"] <= 0.01,
                "noTruncated": pd["truncatedRays"]["harness"] == 0 and pd["truncatedRays"]["runtime"] == 0,
            }
            for cname, ok in checks.items():
                name = f"prodB2.{slug}.{d}.{cname}"
                b2_names.append(name)
                add(name, ok, {"angleHarness": ang["harnessFrameEntryMax"],
                               "angleRuntime": ang["runtimeProductionMax"], "n": pd["n"],
                               "truncated": pd["truncatedRays"]} if cname in ("angleHarness", "angleRuntime", "noTruncated", "samples") else pd)
        # Negative: the broken A34 composition must FAIL production B2 gates
        # on the nurse (median or P95 beyond limits, angle beyond 0.01deg)
        # while the standalone fixed-composition probe passes above.
        b0 = a_brk["perDir"]["cluster0"]
        brk_fail_od = not _med_p95_ok(b0["runtimeProductionVsRef"])
        brk_fail_ang = b0["finalDirAngularErrDeg"]["runtimeProductionMax"] > 0.01
        if slug == "nurse":
            add("prodB2.negative.a34DoubleConversionFailsOd", brk_fail_od, b0["runtimeProductionVsRef"])
            add("prodB2.negative.a34DoubleConversionFailsAngle", brk_fail_ang,
                {"runtimeBrokenMax": b0["finalDirAngularErrDeg"]["runtimeProductionMax"]})
        else:
            # Robert uniform control: broken composition is invisible there.
            add("prodB2.negative.robertUniformControlInvisible",
                _med_p95_ok(b0["runtimeProductionVsRef"]), b0["runtimeProductionVsRef"])
        neg_gpu = a_gpu["negativeDisplacedOriginGpuCluster0"]
        add(f"prodB2.{slug}.negativeDisplacedOriginDetected", neg_gpu["medianAbsErr"] > 0.05, neg_gpu)

    add("crown.original", measure["crownGate"]["original"]["pass"], measure["crownGate"]["original"])
    add("crown.dark", measure["crownGate"]["dark"]["pass"], measure["crownGate"]["dark"])
    add("registration.stageA", measure["stageARegistrationPass"], None)

    production_b2_pass = all(gates[n]["pass"] for n in b2_names) and gates["prodB2.negative.a34DoubleConversionFailsOd"]["pass"]
    verdicts = {
        "productionB2": {"pass": bool(production_b2_pass),
                         "negativeControl": {"a34DoubleConversionFailsOd": gates["prodB2.negative.a34DoubleConversionFailsOd"]["pass"],
                                             "a34DoubleConversionFailsAngle": gates["prodB2.negative.a34DoubleConversionFailsAngle"]["pass"]}},
        "G2": {"pass": bool(all(measure["G2GatePass"][s] for s in ("nurse", "robert"))),
               "perActor": {s: measure["G2GatePass"][s] for s in ("nurse", "robert")}},
        "crown": {"pass": bool(measure["crownGate"]["original"]["pass"] and measure["crownGate"]["dark"]["pass"]),
                  "original": measure["crownGate"]["original"], "dark": measure["crownGate"]["dark"]},
    }
    # Complete G3 (separate verdict; includes regions/black/leakage from measure).
    g3 = {}
    for slug in ("nurse", "robert"):
        for who in ("harness", "runtime"):
            key = f"{slug}-{who}VsCyclesStudio"
            entry = measure["G3"][key]
            ratio = entry["denseVsCycles"]["otherMeanY"] / max(entry["denseVsCycles"]["refMeanY"], 1e-12)
            g3[key] = {
                "completePass": measure["G3GatePass"][key],
                "aggregatePass": entry.get("aggregatePass", measure["G3GatePass"][key]),
                "ratioY": ratio,
                "displayMedian": entry["displayMedianAbsDiffDense"],
                "regions": entry.get("regionalGates", {}),
                "denseBlackFracBelow2": entry["denseBlackFracBelow2"],
                "denseReferenceLeakage": entry["denseReferenceLeakage"],
                "denseDomainDisagreement98": entry.get("denseDomainDisagreement98"),
            }
    verdicts["G3"] = {"pass": bool(g3 and all(v["completePass"] for v in g3.values())),
                      "perConsumer": g3}
    # Encounter (separate reported verdict; not in required exit).
    encounter = {}
    for slug in ("nurse", "robert"):
        for label in ("final", "finalDark"):
            rec = measure["clinicVariants"][slug].get(label)
            if rec:
                encounter[f"{slug}.{label}"] = {
                    "medianY": rec["medianY"], "fracBelow2": rec["fracBelow2"],
                    "fracAbove205": rec["fracAbove205"],
                    "crushedBlack": bool(rec["fracBelow2"] > 0.05),
                    "bleachedWhite": bool(rec["fracAbove205"] > 0.5)}
    verdicts["encounter"] = {
        "pass": bool(encounter and all(not v["crushedBlack"] and not v["bleachedWhite"] for v in encounter.values())),
        "clinics": encounter}
    required_names = [n for n, g in gates.items() if not n.startswith(("g3.",))]
    required_pass = all(gates[n]["pass"] for n in required_names)
    # G3/encounter are verdicts, not gates[] entries; required excludes them by construction.
    return {
        "requiredPass": bool(required_pass),
        "verdicts": verdicts,
        "gates": gates,
        "clinicInvarianceVsA34": measure.get("clinicInvarianceVsA34"),
    }


def main() -> int:
    E = pathlib.Path(sys.argv[1])
    R34 = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else E.parent / "r34"
    measure = json.loads((E / "measure-a35.json").read_text())
    probe = json.loads((E / "production-od-probe.json").read_text())
    probe_broken = json.loads((E / "production-od-probe-broken.json").read_text())
    od = json.loads((R34 / "od-diagnostic-a34.json").read_text())
    sec35 = E / "secondary-diagnostic-a35.json"
    sec = json.loads((sec35 if sec35.exists() else R34 / "secondary-diagnostic-a34.json").read_text())
    out = evaluate(measure, probe, probe_broken, od, sec)
    (E / "acceptance-a35.json").write_text(json.dumps(out, indent=1) + "\n")
    failed = [n for n, g in out["gates"].items() if not g["pass"]]
    print("REQUIRED PASS" if out["requiredPass"] else "REQUIRED FAIL")
    for n in failed:
        print("FAIL", n)
    print("verdicts:", {k: v["pass"] for k, v in out["verdicts"].items()})
    print("failed count:", len(failed), "of", len(out["gates"]))
    return 0 if out["requiredPass"] else 1


if __name__ == "__main__":
    sys.exit(main())
