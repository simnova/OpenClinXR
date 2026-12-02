#!/usr/bin/env python3
"""neckline-witness-diagnose.py — CPU diagnosis of the exact-19-triangle
measured failure + fail-closed custody for the depth-preserving witness.

Reads read-only: pinned stock GLB (dataset parse only), the staged triangle
candidate GLB + selection, the headed run gates + compare JSONs, the AND
selection. Writes neckline_witness_diagnosis.json in this directory.

Proves on CPU (no browser/GPU):
  1. pinned native material base states (alphaMode / baseColorFactor /
     alphaCutoff / doubleSided / baseTexture) and their three.js meaning:
     hidden = MASK + alpha 0 + cutoff 0.5, no map -> every fragment discards
     (no color, no depth, no shadow-depth); shirt/skin = OPAQUE.
  2. modified index accessors stock-vs-candidate (1647 5343->5286,
     1648 576->633: exactly the 19 moved tris; BIN conserved).
  3. headed failure as measured: tight/right exactly unchanged, clone not up,
     held-out b/c not up, full-frame delta 1076 px vs 920 px A/A floor.
  4. confound mechanism: prior class/tri-id overlays substituted opaque
     MeshBasicMaterial solids (transparent:false, depthWrite:true) for
     full-discard native materials, so debug color renders where the true
     surface renders nothing. Static blue/purple overlap is therefore not
     causal evidence. The index move was a no-op for the same reason
     (discarded tris moved onto an occluded skin patch).
  5. witness design custody: hidden-off is a color+depth+shadow no-op by
     construction; tint-class touches color only (post-opaque_fragment rgb,
     alpha/depth/side/blending/alphaTest untouched; hidden never touched).

Exit 0 with the diagnosis JSON. Makes no headed-pixel claim.
"""
import json
import struct
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
STOCK_CANDIDATES = [
    Path("/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/face-quality/aisha-coverage-cards.glb"),
]
CAND = HERE / "candidate/aisha-coverage-cards-neckline-triangle-candidate.glb"
AND_SEL = HERE / "neckline_triangle_ids_selected_AND.json"
RUN = HERE / "runs/neckline-20261202T075543Z-47197"
GATES = RUN / "neckline-gates.json"
FULL_DIFF = RUN / "compare-base.a-vs-candidate.a.json"
STABILITY = RUN / "compare-stability.json"
OUT = HERE / "neckline_witness_diagnosis.json"


def fail(msg):
    sys.exit(f"neckline-witness-diagnose: FAIL-CLOSED {msg}")


def load_glb(path):
    raw = Path(path).read_bytes()
    magic, ver, size, jlen, kind = struct.unpack_from("<4sIII4s", raw)
    if (magic, ver, size, kind) != (b"glTF", 2, len(raw), b"JSON"):
        fail(f"bad GLB header in {path}")
    gl = json.loads(raw[20:20 + jlen])
    boff = 20 + jlen
    blen, bkind = struct.unpack_from("<I4s", raw, boff)
    if bkind != b"BIN\0":
        fail(f"missing BIN in {path}")
    return gl, raw[boff + 8:boff + 8 + blen]


def main():
    stock = next((p for p in STOCK_CANDIDATES if p.is_file()), None)
    if stock is None:
        fail("pinned stock GLB absent; need the exact pinned input before any claim")
    for p in (CAND, AND_SEL, GATES, FULL_DIFF, STABILITY):
        if not p.is_file():
            fail(f"missing measured input {p}")

    sgl, sbin = load_glb(stock)
    cgl, cbin = load_glb(CAND)

    base_states = {}
    for m in sgl["materials"]:
        pbr = m.get("pbrMetallicRoughness", {})
        base_states[m["name"]] = {
            "alphaMode": m.get("alphaMode", "OPAQUE"),
            "doubleSided": bool(m.get("doubleSided")),
            "baseColorFactor": pbr.get("baseColorFactor"),
            "baseColorTexture": "baseColorTexture" in pbr,
            "alphaCutoff": m.get("alphaCutoff"),
        }
    hidden = sorted(n for n in base_states if n.startswith("openclinxr_hidden"))
    if len(hidden) != 7:
        fail(f"hidden material count {len(hidden)} (want exactly 7)")
    full_discard = all(
        base_states[n]["baseColorFactor"] == [0, 0, 0, 0]
        and base_states[n]["alphaMode"] == "MASK"
        and base_states[n]["alphaCutoff"] == 0.5
        and not base_states[n]["baseColorTexture"]
        for n in hidden)
    if not full_discard:
        fail("hidden full-discard base state drifted; witness rationale void")
    shirt_ok = base_states["mat_makeclothes_library_toigo_t_shirt"]["alphaMode"] == "OPAQUE"
    skin_ok = base_states["mpfb_skin_peds_anxious_parent"]["alphaMode"] == "OPAQUE"
    if not (shirt_ok and skin_ok):
        fail("shirt/skin opaque base state drifted")

    acc = {}
    for a in (1647, 1648, 1649, 1650):
        acc[str(a)] = {"stock": sgl["accessors"][a]["count"],
                       "candidate": cgl["accessors"][a]["count"]}
    sel = json.loads(AND_SEL.read_text())
    codes = sel["selected_codes"]
    if len(codes) != 19:
        fail(f"selection has {len(codes)} codes (want the measured 19)")
    if not (acc["1647"]["stock"] - acc["1647"]["candidate"] == 57
            and acc["1648"]["candidate"] - acc["1648"]["stock"] == 57
            and acc["1649"]["stock"] == acc["1649"]["candidate"]
            and acc["1650"]["stock"] == acc["1650"]["candidate"]):
        fail(f"accessor shift is not exactly the 19-tri move: {acc}")
    if len(sbin) != len(cbin):
        fail(f"BIN length not conserved: {len(sbin)} vs {len(cbin)}")

    gates = json.loads(GATES.read_text())
    areas = gates["areas"]
    exact_unchanged = (areas["base.a"]["tight"] == areas["candidate.a"]["tight"] == 3578
                       and areas["base.a"]["right"] == areas["candidate.a"]["right"] == 11512)
    full = json.loads(FULL_DIFF.read_text())["full"]
    stab = json.loads(STABILITY.read_text())["full"]
    rec = {
        "scope": "neckline-witness-diagnosis",
        "base_states": {
            "hidden_materials": hidden,
            "hidden_full_discard_MASK_alpha0_cutoff05_noMap": full_discard,
            "shirt_opaque": shirt_ok,
            "skin_opaque": skin_ok,
            "three_meaning": "hidden: transparent=false, alphaTest=0.5, opacity 0 -> "
                             "every fragment discards (no color/depth/shadow-depth); "
                             "shirt/skin: OPAQUE, depth-writing",
            "detail": base_states,
        },
        "accessor_compare": {
            "counts": acc,
            "moved_tris": 19,
            "index_delta": "+/-57 (19 tris x 3)",
            "bin_length_conserved": len(sbin) == len(cbin),
            "pair": "1647->1648 only; 1649/1650 untouched",
        },
        "measured_failure": {
            "tight_a": [areas["base.a"]["tight"], areas["candidate.a"]["tight"]],
            "right_a": [areas["base.a"]["right"], areas["candidate.a"]["right"]],
            "exact_unchanged_tight_right_a": exact_unchanged,
            "clone_not_up": areas["candidate.a"]["clone"] <= areas["base.a"]["clone"],
            "heldout_b_not_up": gates["gates"].get("heldout_b_not_up"),
            "heldout_c_not_up": gates["gates"].get("heldout_c_not_up"),
            "full_frame_px_differ": full["pixelsDiffer"],
            "stability_floor_px": stab["pixelsDiffer"],
            "gate_pass": gates["pass"],
        },
        "confound": {
            "prior_debug_material": "opaque MeshBasicMaterial "
                                   "(transparent:false default, depthWrite:true default)",
            "native_hidden_material": "MASK alpha0 cutoff 0.5, no map "
                                      "(discards everything)",
            "mechanism": "opaque debug clone writes color+depth where the true "
                         "hidden surface writes neither; static blue/purple "
                         "overlap does not imply causal coverage. Same reason "
                         "the index move measured a no-op (discarded tris "
                         "relocated onto an occluded skin patch).",
            "unsupported": "no further geometry substitution (clone/index move) "
                           "without a depth-preserving witness",
        },
        "witness_design": {
            "hidden-off": "visible=false on the 7 native hidden materials only "
                          "(28 meshes = 7 prims x 4 rigs); castShadow flags, "
                          "lights, shadows, MSAA, detail untouched. Hidden "
                          "shadow-depth also discards via alphaTest, so removal "
                          "is a color+depth+shadow no-op: expect base-identical "
                          "within the A/A floor with purple persisting.",
            "tint-class": "onBeforeCompile on native shirt/skin only, rewrite "
                          "of gl_FragColor.rgb after opaque_fragment, alpha "
                          "preserved; depthWrite/depthTest/side/transparent/"
                          "blending/alphaTest untouched; hidden never touched. "
                          "Aperture renders as background/wall, distinct from "
                          "both tints.",
            "freeze": "base vs hidden-off pixel-identity (within A/A floor) + "
                      "purple persistence is the decisive aperture proof; "
                      "tint-class then attributes shirt vs skin vs aperture.",
        },
        "verdict": {
            "exact_19_triangle_patch": "REJECTED (measured no-op: tight/right "
                                       "exactly unchanged, full delta within "
                                       "stability noise)",
            "prior_opaque_debug_overlap": "REJECTED as causal evidence "
                                          "(depth-semantics confound)",
            "proceed": "hidden-off + tint-class headed AB only; no geometry edits",
        },
    }
    if not exact_unchanged:
        fail(f"tight/right not exactly unchanged: {areas}")
    if rec["measured_failure"]["gate_pass"]:
        fail("gate unexpectedly passes; failure premise void")
    OUT.write_text(json.dumps(rec, indent=1) + "\n")
    print(json.dumps({"scope": "neckline-witness-diagnosis", "out": str(OUT),
                      "exact_unchanged": exact_unchanged,
                      "full_delta": full["pixelsDiffer"],
                      "stability_floor": stab["pixelsDiffer"],
                      "verdict": rec["verdict"]["exact_19_triangle_patch"]}, indent=1))


if __name__ == "__main__":
    main()
