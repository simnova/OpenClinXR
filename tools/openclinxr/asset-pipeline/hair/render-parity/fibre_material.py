#!/usr/bin/env python3
"""A24 S1: shared fibre-material resolver (Python mirror).

Resolves the exact candidate attachment colour (`strand-hair.json[glb].color`,
the value the shipped attachment path consumes) into the versioned material
record consumed by BOTH the Cycles reference (cycles_reference.py
--fibre-material) and the advanced three.js parity shader (which mirrors this
file in parity-fibre-material.ts with the identical canonical hash string).

Mapping (Chiang et al. 2016 reflectance fit; installed Blender 5.2.2 kernel
bsdf_util.h `bsdf_principled_hair_sigma_from_reflectance`; PBRT v4
SigmaAFromReflectance):
  linearRGB = piecewise sRGB decode (exactly once)
  D(betaN)  = 5.969 - 0.215b + 2.532b^2 - 10.73b^3 + 5.574b^4 + 0.245b^5
  sigmaA    = (ln(max(linearRGB, EPSILON)) / D(betaN))^2
EPSILON=1e-6 is the documented zero-reflectance guard (the Blender kernel's
log(max(color,0)) is -inf at black; the guard caps sigmaA at ~(ln1e-6/D)^2 instead).
Shared betaU=betaN=0.3, IOR 1.55, cuticle tilt 2 deg, coat 0. Derived
longitudinalVariance v and azimuthalScale s are recorded distinctly.

Usage:
  fibre_material.py --attachment strand-hair.json --glb-key nurse.glb --out record.json
  fibre_material.py --validate record.json

A26 S3: case-melanin records (principled-melanin-v1) are a distinct record
kind resolved by resolve_melanin() below from the Blender 5.2.2 Principled
Hair melanin equations; validate_record dispatches on the pigment field and
never routes melanin sigmaA back through the legacy hex mapping. Legacy
v1 records/hashes are unchanged.
"""
import argparse, hashlib, json, math, sys
from pathlib import Path

MAPPING_VERSION = 1
REFLECTANCE_EPSILON = 1e-6
BETA_U = 0.3
BETA_N = 0.3
IOR = 1.55
CUTICLE_TILT_DEG = 2.0


def sha256_hex(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def sha256_file(p) -> str:
    return sha256_hex(Path(p).read_bytes())


def srgb_channel_to_linear(c255: float) -> float:
    c = c255 / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def parse_hex(h: str):
    h = h.strip().lower()
    if len(h) != 7 or not h.startswith("#"):
        raise ValueError(f"authored colour {h!r} is not #rrggbb")
    return [int(h[i:i + 2], 16) for i in (1, 3, 5)]


def reflectance_denominator(b: float) -> float:
    return 5.969 - 0.215 * b + 2.532 * b ** 2 - 10.73 * b ** 3 + 5.574 * b ** 4 + 0.245 * b ** 5


def sigma_a_from_linear(linear, beta_n=BETA_N):
    d = reflectance_denominator(beta_n)
    return [(math.log(max(c, REFLECTANCE_EPSILON)) / d) ** 2 for c in linear]


def longitudinal_variance(beta_u=BETA_U) -> float:
    x = 0.726 * beta_u + 0.812 * beta_u ** 2 + 3.7 * beta_u ** 20
    return x * x


def azimuthal_scale(beta_n=BETA_N) -> float:
    return math.sqrt(math.pi / 8.0) * (0.265 * beta_n + 1.194 * beta_n ** 2 + 5.372 * beta_n ** 22)


def _f12(x: float) -> str:
    return f"{x:.12f}"


def canonical_string(rec) -> str:
    # Byte-identical to parity-fibre-material.ts fibreMaterialCanonicalString.
    return "|".join([
        "openclinxr-fibre-material/v1",
        f"glb={rec['glbKey']}",
        f"attachmentSha256={rec['sourceAttachmentSha256']}",
        f"color={rec['authoredSrgbHex'].lower()}",
        "linear=" + ",".join(_f12(v) for v in rec["linearReflectance"]),
        "sigmaA=" + ",".join(_f12(v) for v in rec["absorptionSigmaA"]),
        f"betaU={_f12(rec['roughnessLongitudinal'])}",
        f"betaN={_f12(rec['roughnessAzimuthal'])}",
        f"v={_f12(rec['longitudinalVariance'])}",
        f"s={_f12(rec['azimuthalScale'])}",
        f"ior={_f12(rec['ior'])}",
        f"tiltDeg={_f12(rec['cuticleTiltDeg'])}",
        f"coat={_f12(rec['coat'])}",
        f"eps={_f12(rec['reflectanceEpsilon'])}",
    ])


def material_hash(rec) -> str:
    return sha256_hex(canonical_string(rec).encode("utf-8"))


def resolve(attachment_path, attachment_sha256, glb_key, color_hex) -> dict:
    authored = parse_hex(color_hex)
    linear = [srgb_channel_to_linear(c) for c in authored]
    rec = {
        "mappingVersion": MAPPING_VERSION,
        "sourceAttachmentPath": str(attachment_path),
        "sourceAttachmentSha256": attachment_sha256.lower(),
        "glbKey": glb_key,
        "authoredSrgbHex": color_hex.strip().lower(),
        "authoredSrgb": authored,
        "linearReflectance": linear,
        "absorptionSigmaA": sigma_a_from_linear(linear, BETA_N),
        "roughnessLongitudinal": BETA_U,
        "roughnessAzimuthal": BETA_N,
        "longitudinalVariance": longitudinal_variance(BETA_U),
        "azimuthalScale": azimuthal_scale(BETA_N),
        "ior": IOR,
        "cuticleTiltDeg": CUTICLE_TILT_DEG,
        "cuticleTiltRad": math.radians(CUTICLE_TILT_DEG),
        "coat": 0.0,
        "reflectanceEpsilon": REFLECTANCE_EPSILON,
    }
    rec["materialHash"] = material_hash(rec)
    # Stable key order for consumers reading the JSON file.
    ordered = {"mappingVersion": rec["mappingVersion"], "materialHash": rec["materialHash"]}
    for k in rec:
        if k not in ordered:
            ordered[k] = rec[k]
    return ordered


def resolve_from_attachment(attachment_file, glb_key) -> dict:
    p = Path(attachment_file)
    data = json.loads(p.read_text())
    entry = data.get(glb_key)
    if not isinstance(entry, dict) or not entry.get("color"):
        raise ValueError(f"no attachment colour for {glb_key} in {p} — refusing")
    return resolve(str(p), sha256_file(p), glb_key, entry["color"])


MELANIN_VERSION = 2


def melanin_concentrations(melanin, melanin_redness):
    c = -math.log(max(1.0 - melanin, 0.0001)) + 0.0  # +0.0 normalises -0.0 at melanin=0 (TS toFixed agreement)
    return c, c * (1.0 - melanin_redness), c * melanin_redness


def sigma_a_from_melanin(melanin, melanin_redness):
    _, eu, pheo = melanin_concentrations(melanin, melanin_redness)
    return [eu * 0.506 + pheo * 0.343, eu * 0.841 + pheo * 0.733, eu * 1.653 + pheo * 1.924]


def validate_pigment(p):
    if not isinstance(p, dict):
        raise ValueError("hair pigment: record must be an object — refusing")
    for k in p:
        if k not in ("model", "melanin", "melanin_redness", "selection_seed", "selection_note"):
            raise ValueError(f"hair pigment: unknown field {k} — refusing")
    if p.get("model") != "principled-melanin-v1":
        raise ValueError(f"hair pigment: model {p.get('model')!r} unsupported — refusing")
    for name in ("melanin", "melanin_redness"):
        v = p.get(name)
        if not isinstance(v, (int, float)) or not math.isfinite(v) or v < 0 or v > 1:
            raise ValueError(f"hair pigment: {name} {v!r} is not finite in [0,1] — refusing")
    seed, note = p.get("selection_seed"), p.get("selection_note")
    if (seed is not None) != (note is not None):
        raise ValueError("hair pigment: seeded choices require both selection_seed and selection_note provenance — refusing")
    if seed is not None and (not isinstance(seed, str) or not seed.strip() or not isinstance(note, str) or not note.strip()):
        raise ValueError("hair pigment: selection_seed/selection_note must be non-empty strings — refusing")
    out = {"model": "principled-melanin-v1", "melanin": float(p["melanin"]), "melanin_redness": float(p["melanin_redness"])}
    if seed is not None:
        out["selection_seed"] = seed
        out["selection_note"] = note
    return out


def melanin_canonical_string(rec) -> str:
    # Byte-identical to fibre-material.ts fibreMaterialMelaninCanonicalString.
    p = rec["pigment"]
    conc = rec["pigmentConcentrations"]
    return "|".join([
        "openclinxr-fibre-material/v2-melanin",
        f"actor={rec.get('actorId') or ''}",
        f"glb={rec['glbKey']}",
        f"melanin={_f12(float(p['melanin']))}",
        f"redness={_f12(float(p['melanin_redness']))}",
        f"seed={p.get('selection_seed') or ''}",
        f"note={p.get('selection_note') or ''}",
        f"eumelanin={_f12(conc['eumelanin'])}",
        f"pheomelanin={_f12(conc['pheomelanin'])}",
        "sigmaA=" + ",".join(_f12(v) for v in rec["absorptionSigmaA"]),
        f"betaU={_f12(rec['roughnessLongitudinal'])}",
        f"betaN={_f12(rec['roughnessAzimuthal'])}",
        f"v={_f12(rec['longitudinalVariance'])}",
        f"s={_f12(rec['azimuthalScale'])}",
        f"ior={_f12(rec['ior'])}",
        f"tiltDeg={_f12(rec['cuticleTiltDeg'])}",
        f"coat={_f12(rec['coat'])}",
        f"eps={_f12(rec['reflectanceEpsilon'])}",
    ])


def resolve_melanin(actor_id, glb_key, pigment, attachment_path="case-melanin", attachment_sha256=None) -> dict:
    if not actor_id:
        raise ValueError("fibre material: melanin record requires an actor id — refusing")
    if not glb_key:
        raise ValueError("fibre material: melanin record requires a GLB key — refusing")
    pigment = validate_pigment(pigment)
    _, eu, pheo = melanin_concentrations(pigment["melanin"], pigment["melanin_redness"])
    rec = {
        "mappingVersion": MELANIN_VERSION,
        "sourceAttachmentPath": str(attachment_path),
        "sourceAttachmentSha256": (attachment_sha256 or "0" * 64).lower(),
        "actorId": actor_id,
        "pigment": pigment,
        "pigmentConcentrations": {"eumelanin": eu, "pheomelanin": pheo},
        "glbKey": glb_key,
        "authoredSrgbHex": "",
        "authoredSrgb": [0, 0, 0],
        "linearReflectance": [0.0, 0.0, 0.0],
        "absorptionSigmaA": sigma_a_from_melanin(pigment["melanin"], pigment["melanin_redness"]),
        "roughnessLongitudinal": BETA_U,
        "roughnessAzimuthal": BETA_N,
        "longitudinalVariance": longitudinal_variance(BETA_U),
        "azimuthalScale": azimuthal_scale(BETA_N),
        "ior": IOR,
        "cuticleTiltDeg": CUTICLE_TILT_DEG,
        "cuticleTiltRad": math.radians(CUTICLE_TILT_DEG),
        "coat": 0.0,
        "reflectanceEpsilon": REFLECTANCE_EPSILON,
    }
    rec["materialHash"] = sha256_hex(melanin_canonical_string(rec).encode("utf-8"))
    ordered = {"mappingVersion": rec["mappingVersion"], "materialHash": rec["materialHash"]}
    for k in rec:
        if k not in ordered:
            ordered[k] = rec[k]
    return ordered


def validate_record(rec: dict) -> dict:
    """Recompute from authored colour + hash; raise on any stale/tampered field."""
    if rec.get("pigment"):
        resolved_m = resolve_melanin(rec.get("actorId") or "", rec["glbKey"], rec["pigment"],
                                     rec["sourceAttachmentPath"], rec["sourceAttachmentSha256"])
        def close_m(a, b):
            return abs(a - b) <= 1e-9 * max(1.0, abs(a), abs(b))
        conc = rec.get("pigmentConcentrations") or {}
        ok_m = (
            rec.get("mappingVersion") == MELANIN_VERSION
            and rec.get("materialHash") == resolved_m["materialHash"]
            and rec.get("actorId") == resolved_m["actorId"]
            and close_m(conc.get("eumelanin", float("nan")), resolved_m["pigmentConcentrations"]["eumelanin"])
            and close_m(conc.get("pheomelanin", float("nan")), resolved_m["pigmentConcentrations"]["pheomelanin"])
            and all(close_m(a, b) for a, b in zip(rec["absorptionSigmaA"], resolved_m["absorptionSigmaA"]))
            and close_m(rec["longitudinalVariance"], resolved_m["longitudinalVariance"])
            and close_m(rec["azimuthalScale"], resolved_m["azimuthalScale"])
            and close_m(rec["ior"], resolved_m["ior"])
            and close_m(rec["cuticleTiltDeg"], resolved_m["cuticleTiltDeg"])
            and close_m(rec["coat"], resolved_m["coat"])
        )
        if not ok_m:
            raise ValueError(
                f"fibre material record for actor {rec.get('actorId')} fails validation "
                f"(hash {rec.get('materialHash')} vs recomputed {resolved_m['materialHash']}) — refusing stale/tampered material")
        return resolved_m
    if rec.get("pigmentConcentrations") is not None or rec.get("mappingVersion") == MELANIN_VERSION:
        raise ValueError(f"fibre material record for {rec.get('glbKey')} claims a melanin kind without a pigment record — refusing")
    resolved = resolve(rec["sourceAttachmentPath"], rec["sourceAttachmentSha256"],
                       rec["glbKey"], rec["authoredSrgbHex"])
    def close(a, b):
        return abs(a - b) <= 1e-9 * max(1.0, abs(a), abs(b))
    ok = (
        rec.get("mappingVersion") == MAPPING_VERSION
        and rec.get("materialHash") == resolved["materialHash"]
        and all(close(a, b) for a, b in zip(rec["linearReflectance"], resolved["linearReflectance"]))
        and all(close(a, b) for a, b in zip(rec["absorptionSigmaA"], resolved["absorptionSigmaA"]))
        and close(rec["roughnessLongitudinal"], resolved["roughnessLongitudinal"])
        and close(rec["roughnessAzimuthal"], resolved["roughnessAzimuthal"])
        and close(rec["longitudinalVariance"], resolved["longitudinalVariance"])
        and close(rec["azimuthalScale"], resolved["azimuthalScale"])
        and close(rec["ior"], resolved["ior"])
        and close(rec["cuticleTiltDeg"], resolved["cuticleTiltDeg"])
        and close(rec["coat"], resolved["coat"])
    )
    if not ok:
        raise ValueError(
            f"fibre material record for {rec.get('glbKey')} fails validation "
            f"(hash {rec.get('materialHash')} vs recomputed {resolved['materialHash']}) — refusing stale/tampered material")
    return resolved


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--attachment")
    ap.add_argument("--glb-key")
    ap.add_argument("--out")
    ap.add_argument("--validate", help="record.json to validate and print")
    ap.add_argument("--actor-id", help="case actor id for a melanin record (with --pigment-json)")
    ap.add_argument("--pigment-json", help="hair_pigment JSON object for a melanin record")
    args = ap.parse_args(sys.argv[1:] if len(sys.argv) > 1 else [])
    if args.validate:
        rec = json.loads(Path(args.validate).read_text())
        print(json.dumps(validate_record(rec), indent=1))
        return
    if args.pigment_json:
        if not (args.actor_id and args.glb_key and args.out):
            ap.error("--actor-id, --glb-key and --out are required with --pigment-json")
        pigment = json.loads(args.pigment_json) if args.pigment_json.lstrip().startswith("{") else json.loads(Path(args.pigment_json).read_text())
        sha = sha256_file(args.attachment) if args.attachment else None
        rec = resolve_melanin(args.actor_id, args.glb_key, pigment,
                              args.attachment or "case-melanin", sha)
        Path(args.out).write_text(json.dumps(rec, indent=1) + "\n")
        print(f"WROTE {args.out} hash={rec['materialHash']} sigmaA={rec['absorptionSigmaA']}")
        return
    if not (args.attachment and args.glb_key and args.out):
        ap.error("--attachment, --glb-key and --out are required (or --validate)")
    rec = resolve_from_attachment(args.attachment, args.glb_key)
    Path(args.out).write_text(json.dumps(rec, indent=1) + "\n")
    print(f"WROTE {args.out} hash={rec['materialHash']} sigmaA={rec['absorptionSigmaA']}")


if __name__ == "__main__":
    main()
