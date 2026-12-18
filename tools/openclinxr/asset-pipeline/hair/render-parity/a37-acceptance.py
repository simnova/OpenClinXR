#!/usr/bin/env python3
"""A37 acceptance: separate candidate (phase8) and retained-production verdicts.

Retention rule (brief): phase8 is retained in the shared advanced path only
if it passes numerical reconstruction, original+dark crown, registration,
G2, and regional preservation (no A35-passing G3 region regresses at full
precision; nurse-upper aggregate improves or stays within numerical
variation), with no local strip lattice. Otherwise single10 production is
retained and the phase8 implementation stays as verified diagnostics.
G3-overall and encounter gates are candidate verdicts (nurse-upper G3 is a
carried A35 failure; it does not by itself block retention, but it is a
required gate failure of the acceptance run so exit=1 honestly records
that Stage B remains open). Missing mandatory evidence fails closed.

Usage: a37-acceptance.py EVIDENCE_DIR(r37) [R35_DIR]
"""
import hashlib
import json
import pathlib
import sys


def sha256(p):
    return hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest()


def gate(name, ok, detail, required=True):
    return {"gate": name, "pass": bool(ok), "required": required, "detail": detail}


def le(value, limit):
    return value is not None and value <= limit


def preservation_regressions(studio, a35_measure):
    """A35-passing G3 regions (full precision) that fail under the candidate."""
    regs = []
    a35g3 = (a35_measure or {}).get("G3", {})
    candg3 = (studio or {}).get("G3", {})
    for key, g in a35g3.items():
        cg = candg3.get(key)
        if not cg:
            regs.append(f"{key}:missing-in-candidate")
            continue
        for rn, rg in (g.get("regionalGates") or {}).items():
            if rg.get("pass") and not (cg.get("regionalGates", {}).get(rn) or {}).get("pass"):
                regs.append(
                    f"{key}:{rn} ratioY A35={rg.get('ratioY')} cand={(cg.get('regionalGates', {}).get(rn) or {}).get('ratioY')}")
    return regs


def nurse_upper_delta(studio, a35_measure):
    """Candidate minus A35 nurse-upper ratioY, averaged over both consumers."""
    vals = []
    for key in ("nurse-harnessVsCyclesStudio", "nurse-runtimeVsCyclesStudio"):
        a35 = (((a35_measure or {}).get("G3", {}).get(key) or {}).get("regionalGates", {}).get("upper") or {}).get("ratioY")
        cand = ((((studio or {}).get("G3", {}).get(key) or {}).get("regionalGates", {}).get("upper") or {}).get("ratioY"))
        if a35 is not None and cand is not None:
            vals.append((key, cand - a35, a35, cand))
    return vals


RETENTION_GATES = [
    "reconstruction.timings", "reconstruction.reproduction", "bench.modesBound",
    "renderedRecon.phase8", "crown.original.phase8", "crown.dark.phase8",
    "crown.localStrips", "periodicity", "registration", "G2.candidate",
    "preservation.regions", "preservation.nurseUpper", "anchor",
]


def retention_decision(gate_list):
    by_name = {g["gate"]: g["pass"] for g in gate_list}
    missing = [n for n in RETENTION_GATES if n not in by_name]
    failed = [n for n in RETENTION_GATES if n in by_name and not by_name[n]]
    if missing:
        return "single10", f"mandatory retention evidence missing ({', '.join(missing)}); single10 retained fail-closed"
    if failed:
        return "single10", f"phase8 fails retention subset ({', '.join(failed)}); single10 retained"
    return "phase8", "phase8 passes reconstruction/crown/registration/G2/preservation/local-strip retention subset"


def main():
    E = pathlib.Path(sys.argv[1])
    R35 = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else E.parent / "r35"
    R36 = E.parent / "r36"
    gates = []
    verdicts = {"candidate": "phase8"}

    def load_required(rel, gate_name):
        p = E / rel
        if not p.exists():
            gates.append(gate(gate_name, False, f"missing mandatory evidence {rel}"))
            return None
        return json.load(open(p))

    M = load_required("measure-a37.json", "evidence.measureClinic")
    S = load_required("measure-a37-studio.json", "evidence.measureStudio")
    T = load_required("timings-a37.json", "evidence.timings")
    REP = load_required("phase8-reproduction-a37.json", "evidence.reproduction")

    # ---- numerical reconstruction (timings tool, newly generated fields) ----
    if T:
        ok = True
        detail = {}
        for slug in ("nurse", "robert"):
            rec = (((T.get("actors") or {}).get(slug) or {}).get("reconstruction") or {})
            g = rec.get("gates") or {}
            phase_ok = True
            for mode in ("single10", "single5", "phase8"):
                for ph in ((((T["actors"][slug].get("timings") or {}).get(mode) or {}).get("phases")) or []):
                    phase_ok = phase_ok and le(ph.get("integratedKappaRelErrVsFine"), 1e-5) and le(ph.get("energyImbalanceMaxRel"), 0.01)
            nphase = len(((((T["actors"].get(slug) or {}).get("timings") or {}).get("phase8") or {}).get("phases")) or [])
            slug_ok = bool(le(g.get("floatL1Max"), 0.001) and le(g.get("halfL1Max"), 0.002)
                           and (rec.get("nPointsUsed") or 0) >= 10000 and nphase == 8 and phase_ok)
            ok = ok and slug_ok
            detail[slug] = {"floatL1Max": g.get("floatL1Max"), "halfL1Max": g.get("halfL1Max"),
                            "nPointsUsed": rec.get("nPointsUsed"), "phase8Count": nphase, "phaseAccountingOk": phase_ok}
        gates.append(gate("reconstruction.timings", ok, detail))
    # ---- reproduction from A36 dumps + negative controls ----
    if REP:
        ok = True
        detail = {}
        for ev in REP.get("evaluations", []):
            fmax = max(ev.get("floatL1Rel") or [9])
            hmax = max(ev.get("halfL1RelVsFloatDirect") or [9])
            ev_ok = fmax <= 0.001 and hmax <= 0.002
            ok = ok and ev_ok
            detail[ev.get("label")] = {"floatL1Max": fmax, "halfL1Max": hmax, "n": ev.get("n")}
        ctrl = REP.get("negativeControls", {})
        ctrl_detail = {}
        ctrl_ok = True
        for name in ("missingPhase_s7", "duplicatePhase_c0x2_s7missing", "wrongOutputOrigin_plus5mmX", "displayAveraged"):
            v = (ctrl.get(name) or {}).get("l1Rel") or (ctrl.get(name) or {}).get("l1RelInDisplaySpace") or []
            detected = bool(v) and max(v) > 0.002
            ctrl_ok = ctrl_ok and detected
            ctrl_detail[name] = {"maxL1": max(v) if v else None, "detectedAboveGate": detected}
        ok = ok and ctrl_ok and bool(REP.get("evaluations"))
        gates.append(gate("reconstruction.reproduction", ok, {"evaluations": detail, "negativeControls": ctrl_detail}))
    elif REP is None:
        gates.append(gate("reconstruction.reproduction", False, "missing (already gated)"))

    # ---- clinic bench mode binding + rendered reconstruction ----
    if M and M.get("benchVariants"):
        bv = M["benchVariants"]
        expect = {"single10": "single10", "single5": "single5", "phase8": "phase8",
                  "phase8anchor": "phase8", "constant": "single10"}
        ok = True
        detail = {}
        for vid, want in expect.items():
            if vid not in bv:
                continue
            got = (bv[vid].get("diagnostics") or {}).get("transportReconstructionMode") or bv[vid].get("reconstructionMode")
            grid = bv[vid].get("grid") or {}
            key_ok = ("recon=phase8" in (bv[vid].get("cacheKey") or "")) if want == "phase8" else True
            phases_ok = (len(bv[vid].get("phases") or []) == 8) if want == "phase8" else True
            this_ok = got == want and key_ok and phases_ok and bool(grid.get("nx"))
            ok = ok and this_ok
            detail[vid] = {"mode": got, "grid": grid, "cacheKeyHasReconPhase8": "recon=phase8" in (bv[vid].get("cacheKey") or "")}
        ok = ok and "phase8" in bv and "single10" in bv
        gates.append(gate("bench.modesBound", ok, detail))
        recon = M.get("reconstruction", {})
        def recon_ok(v):
            r = recon.get(v, {})
            return le((r.get("dense", {}).get("Y") or {}).get("l1Rel"), 0.01) and le((r.get("crownFrag", {}).get("Y") or {}).get("l1Rel"), 0.01)
        gates.append(gate("renderedRecon.phase8", recon_ok("phase8"), recon.get("phase8")))
        gates.append(gate("renderedRecon.single10", recon_ok("single10"), recon.get("single10")))

    # ---- crown original / dark / local strips / periodicity ----
    crown = (M or {}).get("crownPng", {})
    p8 = crown.get("phase8", {})
    gates.append(gate("crown.original.phase8",
                      le(p8.get("p95AbsRowDiff"), 1.50) and le(p8.get("bin8Amplitude"), 0.40),
                      {"p95": p8.get("p95AbsRowDiff"), "bin8": p8.get("bin8Amplitude"),
                       "troughValid": (p8.get("box") or {}).get("troughRowSmoothedValidEndpoints"),
                       "troughFull": (p8.get("box") or {}).get("troughRowSmoothedFull")}))
    dark = (M or {}).get("darkPhase8Wrapper", {})
    gates.append(gate("crown.dark.phase8",
                      le(dark.get("p95AbsRowDiff"), 3.75) and le(dark.get("bin8Amplitude"), 0.70),
                      {"p95": dark.get("p95AbsRowDiff"), "bin8": dark.get("bin8Amplitude"),
                       "missingMandatory": not bool(dark)}))
    strips = p8.get("strips") or {}
    strip_detail = {}
    strips_ok = len(strips) == 4
    for name, st in strips.items():
        s_ok = le(st.get("p95AbsRowDiff"), 1.50) and le(st.get("bin8Amplitude"), 0.40)
        strips_ok = strips_ok and s_ok
        strip_detail[name] = {"p95": st.get("p95AbsRowDiff"), "bin8": st.get("bin8Amplitude"),
                              "rowPeak": st.get("rowPeriod6to20Max"), "colPeak": st.get("colPeriod6to20Max"), "pass": s_ok}
    gates.append(gate("crown.localStrips", strips_ok, strip_detail))
    bin8 = p8.get("bin8Amplitude")
    red170 = (1 - bin8 / 1.70) if bin8 is not None else None
    red233 = (1 - bin8 / 2.33) if bin8 is not None else None
    gates.append(gate("periodicity",
                      bool(red170 is not None and red170 >= 0.70 and red233 >= 0.70 and strips_ok),
                      {"bin8": bin8, "reductionVs1.70": red170, "reductionVs2.33": red233,
                       "boxRowPeak": (p8.get("box") or {}).get("rowPeriod6to20Max"),
                       "boxColPeak": (p8.get("box") or {}).get("colPeriod6to20Max")}))

    # ---- anchor permutation ----
    anch = (M or {}).get("anchorComparison", {})
    rt = anch.get("rt") or {}
    gates.append(gate("anchor",
                      le(rt.get("rtSecondaryYl1RelInterior"), 0.001) and le(anch.get("pngDenseP95"), 2.0),
                      anch))

    # ---- carried A35 OD evaluator by hash; live correspondence unverified ----
    a35acc_path = R35 / "acceptance-a35.json"
    carried = {}
    if a35acc_path.exists():
        A35 = json.load(open(a35acc_path))
        v35 = A35.get("verdicts", {})
        def vpass(name):
            v = v35.get(name)
            return bool(v.get("pass")) if isinstance(v, dict) else v is True
        carried = {"a35AcceptanceSha256": sha256(a35acc_path),
                   "a35MeasureSha256": sha256(R35 / "measure-a35.json") if (R35 / "measure-a35.json").exists() else None,
                   "productionB2Pass": vpass("productionB2"), "g2Pass": vpass("G2"), "g3Pass": vpass("G3")}
        gates.append(gate("od.evaluator.carriedA35", carried["productionB2Pass"],
                          f"carried by hash {carried['a35AcceptanceSha256'][:16]}"))
    else:
        gates.append(gate("od.evaluator.carriedA35", False, "A35 acceptance missing"))
    gates.append(gate("od.liveCorrespondence", False,
                      "UNVERIFIED: live consumer-bound OD correspondence explicitly unverified unless independently demonstrated; A35 evaluator evidence preserved by hash",
                      required=False))
    verdicts["odLiveCorrespondence"] = "unverified"
    verdicts["carriedA35"] = carried

    # ---- studio: registration / G2 / G3 / preservation / encounter ----
    a35_measure = None
    if (R35 / "measure-a35.json").exists():
        a35_measure = json.load(open(R35 / "measure-a35.json"))
    if S:
        gates.append(gate("registration", bool(S.get("registrationPass")), S.get("registration")))
        gates.append(gate("G2.candidate", bool(S.get("g2Pass")), S.get("G2")))
        gates.append(gate("G3.candidate", bool(S.get("g3Pass")), S.get("G3")))
        regs = preservation_regressions(S, a35_measure)
        verdicts["candidatePreservationRegressions"] = regs
        gates.append(gate("preservation.regions", not regs and a35_measure is not None,
                          regs or "all A35-passing G3 regions preserved at full precision"))
        deltas = nurse_upper_delta(S, a35_measure)
        # nurse upper must improve or remain within numerical variation (allow -0.001 slack)
        nu_ok = bool(deltas) and all(d >= -0.001 for _, d, _, _ in deltas)
        verdicts["nurseUpperDeltas"] = [{"key": k, "delta": d, "a35": a, "candidate": c} for k, d, a, c in deltas]
        gates.append(gate("preservation.nurseUpper", nu_ok, verdicts["nurseUpperDeltas"]))
        if a35_measure:
            # Robert aggregate preservation: A35 aggregate ratioY passing consumers stay in .80-1.25 if they passed before.
            agg_detail = []
            agg_ok = True
            for key, g in (a35_measure.get("G3") or {}).items():
                ph35 = g.get("denseVsCycles") or {}
                r35 = (ph35.get("otherMeanY") / ph35["refMeanY"]) if ph35.get("refMeanY") else None
                cg = (S.get("G3") or {}).get(key) or {}
                phc = cg.get("denseVsCycles") or {}
                rc = (phc.get("otherMeanY") / phc["refMeanY"]) if phc.get("refMeanY") else None
                passed35 = bool(r35 is not None and 0.80 <= r35 <= 1.25 and g.get("aggregatePass"))
                if passed35:
                    this_ok = rc is not None and 0.80 <= rc <= 1.25
                    agg_ok = agg_ok and this_ok
                    agg_detail.append({"key": key, "a35AggregateRatioY": r35, "candidateAggregateRatioY": rc, "preserved": this_ok})
            verdicts["aggregatePreservation"] = agg_detail
            gates.append(gate("preservation.aggregate", agg_ok and bool(agg_detail) or not agg_detail, agg_detail))
        gates.append(gate("encounter.candidate", bool(S.get("encounterPass")), S.get("encounter")))
        verdicts["encounterDetail"] = S.get("encounter")
    else:
        for name in ("registration", "G2.candidate", "G3.candidate", "preservation.regions",
                     "preservation.nurseUpper", "encounter.candidate"):
            gates.append(gate(name, False, "missing measure-a37-studio.json"))

    retained, rationale = retention_decision(gates)
    verdicts["retainedProduction"] = retained
    verdicts["retentionRationale"] = rationale
    verdicts["gates"] = gates
    required_fails = [g for g in gates if g["required"] and not g["pass"]]
    verdicts["requiredFailures"] = [g["gate"] for g in required_fails]
    verdicts["hashes"] = {
        "measure-a37.json": sha256(E / "measure-a37.json") if (E / "measure-a37.json").exists() else None,
        "measure-a37-studio.json": sha256(E / "measure-a37-studio.json") if (E / "measure-a37-studio.json").exists() else None,
        "timings-a37.json": sha256(E / "timings-a37.json") if (E / "timings-a37.json").exists() else None,
        "phase8-reproduction-a37.json": sha256(E / "phase8-reproduction-a37.json") if (E / "phase8-reproduction-a37.json").exists() else None,
        "r36-source-accounting": sha256(R36 / "source-accounting-a36.json") if (R36 / "source-accounting-a36.json").exists() else None,
    }
    out = E / "acceptance-a37.json"
    with open(out, "w") as fh:
        json.dump(verdicts, fh, indent=1)
    print("candidate phase8; retainedProduction", retained, "-", rationale)
    for g in gates:
        print(("PASS" if g["pass"] else "FAIL"), g["gate"], ("(not required)" if not g["required"] else ""))
    print("required failures:", verdicts["requiredFailures"])
    print("WROTE", out)
    return 1 if required_fails else 0


if __name__ == "__main__":
    sys.exit(main())
