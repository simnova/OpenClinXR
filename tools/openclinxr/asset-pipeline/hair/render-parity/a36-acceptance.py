#!/usr/bin/env python3
"""A36 acceptance: separate verdicts for rendered attribution, energy, source
reconstruction, OD evaluator, live OD correspondence, G2, G3, crown, encounter.

Candidate decision (brief S2):
  - C1 (5mm) retained only if its clinic PNG crown passes the original gate
    (P95<=1.50, bin8<=0.40); photometry gates for a retained C1 must come from
    fresh studio evidence (measure-a36-studio.json) or those verdicts fail missing.
  - Otherwise production (C0) is retained and A35 studio/clinic verdicts are
    carried forward by explicit sha256 reference (C0 PNG equivalence is
    measured in a36-measure-a36.json:a35Equivalence).

Usage: a36-acceptance.py EVIDENCE_DIR(r36) [R35_DIR]
Exit 1 if any required gate fails (liveOdCorrespondence is reported
UNVERIFIED and excluded from the required exit, per the A35 qualification
that keeps shared-evaluator and live-consumer verdicts separate).
"""
import hashlib, json, pathlib, sys

def sha256(p):
    return hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest()

def gate(name, ok, detail, required=True):
    return {"gate": name, "pass": bool(ok), "required": required, "detail": detail}

def crown_gate(p95, bin8, p95_limit, bin8_limit):
    return bool(p95 is not None and bin8 is not None and p95 <= p95_limit and bin8 <= bin8_limit)

def preservation_regressions(studio, a35_measure):
    """Regions passing in A35 G3 that fail in the candidate studio measure."""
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
                regs.append(f"{key}:{rn} ratioY A35={rg.get('ratioY')} cand={(cg.get('regionalGates', {}).get(rn) or {}).get('ratioY')}")
    return regs

def decide_candidate(crown_png, studio=None, a35_measure=None):
    """Return (candidateId, rationale). C1 only on a clinic crown pass AND
    preserved A35-passing G3 regions (pre-registered retention rule)."""
    c1 = crown_png.get("c1")
    if c1 and crown_gate(c1.get("p95AbsRowDiff"), c1.get("bin8Amplitude"), 1.50, 0.40):
        if studio is None:
            return "c1", "C1 clinic crown passes original gate; studio preservation evidence pending"
        regs = preservation_regressions(studio, a35_measure)
        if regs:
            return "c0", f"C1 crown passes but FAILS preservation rule ({'; '.join(regs)}); A35 production retained, C1 rejected"
        return "c1", "C1 clinic crown passes original gate and preserves all A35-passing G3 regions"
    return "c0", "C1 does not pass the original crown gate (or absent); A35 production transport retained"

def rel_le(value, limit):
    return value is not None and value <= limit

def main():
    E = pathlib.Path(sys.argv[1])
    R35 = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else E.parent / "r35"
    measure_path = E / "measure-a36.json"
    if not measure_path.exists():
        print("MISSING measure-a36.json — cannot accept"); return 1
    M = json.load(open(measure_path))
    gates = []
    verdicts = {}

    crown_png = M.get("crownPng", {})
    studio = None
    studio_path0 = E / "measure-a36-studio.json"
    if studio_path0.exists():
        studio = json.load(open(studio_path0))
    a35_measure = None
    if (R35 / "measure-a35.json").exists():
        a35_measure = json.load(open(R35 / "measure-a35.json"))
    candidate, rationale = decide_candidate(crown_png, studio, a35_measure)
    verdicts["candidate"] = {"id": candidate, "rationale": rationale}
    if studio is not None and a35_measure is not None:
        verdicts["candidatePreservationRegressions"] = preservation_regressions(studio, a35_measure)
        # Required only when a correction is actually retained: when the
        # regression correctly rejects it (candidate c0), this records the
        # rejection evidence without double-counting it as a failure.
        gates.append(gate("candidate.preservation", not verdicts["candidatePreservationRegressions"],
                          verdicts["candidatePreservationRegressions"] or "all A35-passing G3 regions preserved at full precision",
                          required=(candidate == "c1")))

    # --- rendered attribution ---
    recon = M.get("reconstruction", {})
    def recon_ok(v):
        r = recon.get(v, {})
        d = r.get("dense", {}).get("Y", {}); c = r.get("crownFrag", {}).get("Y", {})
        return rel_le(d.get("l1Rel"), 0.01) and rel_le(c.get("l1Rel"), 0.01)
    c0crown = crown_png.get("c0", {}); c1crown = crown_png.get("c1", {}); c3crown = crown_png.get("c3", {})
    rep = M.get("repeatNoise", {})
    rep_p95 = (rep.get("png") or {}).get("crownP95") if isinstance(rep, dict) else None
    if c3crown and c0crown and rep_p95 is not None:
        if c3crown["p95AbsRowDiff"] <= max(1.5 * rep_p95, 0.25 * c0crown["p95AbsRowDiff"]):
            attribution = "spatial-field-dominant (constant indirect removes/reduces the trough)"
        elif abs(c3crown["p95AbsRowDiff"] - c0crown["p95AbsRowDiff"]) <= 3 * rep_p95:
            attribution = "response-dominant (constant indirect retains the trough within repeat noise)"
        else:
            attribution = "mixed (constant field changes but does not remove the trough)"
    else:
        attribution = "undetermined (constant control or repeat noise missing)"
    verdicts["renderedAttribution"] = attribution
    gates.append(gate("recon.c0.dense<=1%", recon_ok("c0"), recon.get("c0", {}).get("dense", {}).get("Y")))
    gates.append(gate("recon.c0.crown<=1%", rel_le(recon.get("c0", {}).get("crownFrag", {}).get("Y", {}).get("l1Rel"), 0.01),
                      recon.get("c0", {}).get("crownFrag", {}).get("Y")))
    for v in ("c1", "c2x", "c2y", "c2z", "c2xyz", "c3"):
        if v in recon:
            gates.append(gate(f"recon.{v}.dense<=1%", recon_ok(v), recon[v].get("dense", {}).get("Y")))
    gates.append(gate("attribution.determined", attribution != "undetermined (constant control or repeat noise missing)", attribution))

    # --- variant energy (bench) ---
    bench_vars = M.get("benchVariants", {})
    energy_ok = True; energy_detail = {}
    for vid, bv in (bench_vars or {}).items():
        e = bv.get("energy") or {}
        imb = e.get("residual") and [abs(e["residual"][c]) / max(abs(e["injected"][c]), 1e-30) for c in range(3)]
        ok = bool(imb) and max(imb) <= 0.01
        energy_ok = energy_ok and ok
        energy_detail[vid] = {"grid": bv.get("grid"), "imbalanceRel": imb, "elapsedMs": bv.get("elapsedMs"),
                              "constantIndirectRgb": bv.get("constantIndirectRgb")}
    gates.append(gate("energy.variants<=1%", energy_ok, energy_detail))

    # --- source accounting ---
    src = M.get("sourceAccounting", {})
    srccoll = M.get("sourceCollector", {})
    if src.get("missing"):
        gates.append(gate("sourceReconstruction", False, "missing source-accounting-a36.json"))
    else:
        coll_ok = rel_le(srccoll.get("maxAbsDiffVsProduction"), 1e-6)
        gates.append(gate("source.collectorReplication", coll_ok, srccoll))
        for gl in ("c0", "c1"):
            g = src.get(gl)
            if not g:
                continue
            dense_rel = g.get("sumVsSecondaryDenseRelPerChannel") or []
            crown_rel = g.get("sumVsSecondaryCrownRelPerChannel") or []
            gates.append(gate(f"source.{gl}.sumVsSecondary.dense<=1%",
                              bool(dense_rel) and all(rel_le(x, 0.01) for x in dense_rel), dense_rel))
            gates.append(gate(f"source.{gl}.sumVsSecondary.crown<=1%",
                              bool(crown_rel) and all(rel_le(x, 0.01) for x in crown_rel), crown_rel))
            gates.append(gate(f"source.{gl}.perLightInjectedSumVsCombined<=1%",
                              bool(g.get("perLightInjectedSumRelDiffVsCombined")) and all(rel_le(x, 0.01) for x in g["perLightInjectedSumRelDiffVsCombined"]),
                              g.get("perLightInjectedSumRelDiffVsCombined")))
            imb = (g.get("combinedEnergy") or {}).get("imbalanceRel") or []
            gates.append(gate(f"source.{gl}.combinedEnergy<=1%", bool(imb) and max(imb) <= 0.01, imb))
            nlight = len(g.get("perLight") or [])
            gates.append(gate(f"source.{gl}.allLightsPresent", nlight == srccoll.get("effective"),
                              {"solved": nlight, "effective": srccoll.get("effective")}))

    # --- OD evaluator (carried A35 by hash) + live correspondence (unverified) ---
    a35acc_path = R35 / "acceptance-a35.json"
    carried = {}
    if a35acc_path.exists():
        A35 = json.load(open(a35acc_path))
        # A35 acceptance structure: find productionB2/G2 verdicts defensively.
        def find(obj, key):
            if isinstance(obj, dict):
                if key in obj: return obj[key]
                for v in obj.values():
                    r = find(v, key)
                    if r is not None: return r
            if isinstance(obj, list):
                for v in obj:
                    r = find(v, key)
                    if r is not None: return r
            return None
        v35 = A35.get("verdicts", {})
        def vpass(name):
            v = v35.get(name)
            return bool(v.get("pass")) if isinstance(v, dict) else v is True
        carried = {"a35AcceptanceSha256": sha256(a35acc_path),
                   "a35MeasureSha256": sha256(R35 / "measure-a35.json") if (R35 / "measure-a35.json").exists() else None,
                   "productionB2": v35.get("productionB2"), "g2": v35.get("G2"), "g3": v35.get("G3"),
                   "productionB2Pass": vpass("productionB2"), "g2Pass": vpass("G2"), "g3Pass": vpass("G3")}
        gates.append(gate("od.evaluator.carriedA35", carried["productionB2Pass"],
                          f"carried by hash {carried['a35AcceptanceSha256'][:16]}; A35 productionB2.pass={carried['productionB2Pass']}"))
    else:
        gates.append(gate("od.evaluator.carriedA35", False, "A35 acceptance missing"))
    gates.append(gate("od.liveCorrespondence", False,
                      "UNVERIFIED: A35 qualification stands — standalone probe verifies shared GLSL composition; "
                      "live consumer-bound per-ray correspondence not measured in A36; no inferred pass",
                      required=False))
    verdicts["odLiveCorrespondence"] = "unverified"

    # --- crown + periodicity ---
    cand_crown = crown_png.get(candidate, {})
    gates.append(gate("crown.original.candidate", crown_gate(cand_crown.get("p95AbsRowDiff"), cand_crown.get("bin8Amplitude"), 1.50, 0.40),
                      {"candidate": candidate, "p95": cand_crown.get("p95AbsRowDiff"), "bin8": cand_crown.get("bin8Amplitude")}))
    if candidate == "c0":
        a35dark = (json.load(open(R35 / "measure-a35.json")).get("crown", {}).get("finalDark")
                   if (R35 / "measure-a35.json").exists() else None)
        dark_ok = bool(a35dark) and crown_gate(a35dark.get("p95AbsRowDiff"), a35dark.get("bin8Amplitude"), 3.75, 0.70)
        gates.append(gate("crown.dark.carriedA35", dark_ok,
                          {"a35DarkP95": (a35dark or {}).get("p95AbsRowDiff"), "a35DarkBin8": (a35dark or {}).get("bin8Amplitude"),
                           "measureSha256": carried.get("a35MeasureSha256")}))
    else:
        cd = M.get("crownCandidateDark") or {}
        gates.append(gate("crown.dark.candidate", crown_gate(cd.get("p95AbsRowDiff"), cd.get("bin8Amplitude"), 3.75, 0.70),
                          {"p95": cd.get("p95AbsRowDiff"), "bin8": cd.get("bin8Amplitude"),
                           "note": "candidate dark from clinic-nurse-a36cand-dark (5mm default)" if cd else "candidate dark clinic capture missing — required evidence"}))
    bin8_cand = cand_crown.get("bin8Amplitude")
    red = (1 - bin8_cand / 1.70) if bin8_cand is not None else None
    gates.append(gate("periodicity.reduction>=70%vsA32bin8_1.70", rel_le(0.70, red) if red is not None else False,
                      {"bin8": bin8_cand, "reduction": red,
                       "worstRowPeriod": cand_crown.get("rowPeriod6to20Max"), "worstColPeriod": cand_crown.get("colPeriod6to20Max")}))

    # --- G2 / G3 / encounter ---
    studio_path = E / "measure-a36-studio.json"
    if candidate == "c0":
        gates.append(gate("G2.carriedA35", bool(carried.get("g2Pass")),
                          f"production unchanged; A35 G2.pass={carried.get('g2Pass')} carried by hash {carried.get('a35AcceptanceSha256')}"))
        gates.append(gate("G3.carriedA35", bool(carried.get("g3Pass")),
                          f"A35 G3.pass={carried.get('g3Pass')} carried by hash (nurse upper FAIL stands; see A35 RESULT)"))
        gates.append(gate("encounter.carriedA35", False, "A35 encounter failures carried unchanged (nurse dark crushed, robert bleached)"))
    elif studio_path.exists():
        S = json.load(open(studio_path))
        gates.append(gate("G2.candidate", bool(S.get("g2Pass")), S.get("g2")))
        gates.append(gate("G3.candidate", bool(S.get("g3Pass")), S.get("g3")))
        gates.append(gate("encounter.candidate", bool(S.get("encounterPass")), S.get("encounter")))
    else:
        gates.append(gate("G2.candidate", False, "missing measure-a36-studio.json for retained C1"))
        gates.append(gate("G3.candidate", False, "missing measure-a36-studio.json for retained C1"))
        gates.append(gate("encounter.candidate", False, "missing measure-a36-studio.json for retained C1"))

    # --- A35 C0 equivalence (production unchanged proof when candidate=c0) ---
    eq = M.get("a35Equivalence", {})
    gates.append(gate("a35Equivalence.c0png", bool(eq) and not eq.get("missing"), eq, required=(candidate == "c0")))

    verdicts["gates"] = gates
    verdicts["carriedA35"] = carried
    required_fails = [g for g in gates if g["required"] and not g["pass"]]
    verdicts["requiredFailures"] = [g["gate"] for g in required_fails]
    out = E / "acceptance-a36.json"
    with open(out, "w") as fh:
        json.dump(verdicts, fh, indent=1)
    print("candidate", candidate, "-", rationale)
    print("attribution", attribution)
    for g in gates:
        print(("PASS" if g["pass"] else "FAIL"), g["gate"], ("(not required)" if not g["required"] else ""))
    print("required failures:", verdicts["requiredFailures"])
    print("WROTE", out)
    return 1 if required_fails else 0

if __name__ == "__main__":
    sys.exit(main())
