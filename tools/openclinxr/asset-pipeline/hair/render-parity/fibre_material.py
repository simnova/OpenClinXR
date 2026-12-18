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


def validate_record(rec: dict) -> dict:
    """Recompute from authored colour + hash; raise on any stale/tampered field."""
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
    args = ap.parse_args(sys.argv[1:] if len(sys.argv) > 1 else [])
    if args.validate:
        rec = json.loads(Path(args.validate).read_text())
        print(json.dumps(validate_record(rec), indent=1))
        return
    if not (args.attachment and args.glb_key and args.out):
        ap.error("--attachment, --glb-key and --out are required (or --validate)")
    rec = resolve_from_attachment(args.attachment, args.glb_key)
    Path(args.out).write_text(json.dumps(rec, indent=1) + "\n")
    print(f"WROTE {args.out} hash={rec['materialHash']} sigmaA={rec['absorptionSigmaA']}")


if __name__ == "__main__":
    main()
