#!/usr/bin/env python3
"""hair_generate station helper: child head scaling + install through ship code.

The generator (tools/openclinxr/asset-pipeline/hair/hairbox/generate.py) is
called as-is. Its sizes are metres for adult heads (floors, ear zones, hairline
bands, tie disc, lengths). For a child-sized head this helper:

  prepare  measures the actor head with hairbox avatar intake, and when the
           mean skull radius is child-sized (measuredScaleUp = canonical
           adult mean radius 0.09 m / measured mean radius > 1.05) writes a
           uniformly scaled-up copy of the GLB (positions, node translations,
           inverse bind matrices conjugated by the scale, POSITION min/max)
           for the generator to build on. Gathered styles instead generate
           on the ORIGINAL GLB (the Blender gathered path refuses a scaled
           copy), so their generation scale is 1.
           Adult heads (measuredScaleUp <= 1.05) are returned unchanged: the
           original GLB path, so adult builds are byte-identical to direct
           generate.py. prepare reports generateScaleUp: the scale of the
           space the generator actually builds in (measuredScaleUp for a
           scaled copy, 1.0 for the original GLB).
  finish   after generate.py wrote hair.cxrhair in the generation space,
           scales every metre quantity in the .cxrhair back by
           1/generateScaleUp (guide xyz, header width/frizz/bounds, LOD
           switch distances, SKUL centre/radii; dimensionless fields
           untouched; a generation scale of 1 leaves the bytes untouched),
           rewrites the manifest avatar/artifact to the original actor, and
           writes the strand-hair.json entry through ship_strand_hair.head_of
           on the ORIGINAL glb. With --install it installs through
           ship_strand_hair.install_groom (the one install path: groom file
           plus index entry beside the GLB, colour included).

ship_strand_hair.py's CLI main() is not used for install: it refuses any GLB
whose name contains "child" and re-finishes with adult defaults regardless of
recipe. The finish step reuses ship.Glb/head_of (the existing ship code) and
the shipped groom bytes are the generator's own finished output.

Usage:
  stage.py prepare --glb <actor.glb> --work <dir>   -> one JSON line
  stage.py finish --glb <actor.glb> --out <groomdir> --scale-up <generation f>
             [--measured-scale-up <f>] --colour <#rrggbb> --install true|false
             --style-id <id>
"""
import argparse
import hashlib
import json
import os
import struct
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, *[".."] * 5))
HAIRBOX = os.path.join(ROOT, "tools/openclinxr/asset-pipeline/hair/hairbox")
STRAND = os.path.join(ROOT, "tools/openclinxr/asset-pipeline/hair/strand-hair")
for _p in (HAIRBOX, STRAND):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import avatar as av_mod  # noqa: E402
import hairbox as hb  # noqa: E402
import ship_strand_hair as ship  # noqa: E402

# Canonical adult mean skull radius: mean of hair_groom.SKULL_RADII
# [0.076, 0.100, 0.094] m. Adult actors measure at or above this (scaleUp <= 1
# for the shipped adult bodies); the MPFB child measures ~0.0815 m.
CANONICAL_ADULT_MEAN_RADIUS_M = 0.09
CHILD_SCALE_THRESHOLD = 1.05

_DTYPES = {5126: "<f4", 5125: "<u4", 5123: "<u2", 5121: "u1", 5122: "<i2", 5120: "i1"}
_WIDTHS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def _glb_parts(raw):
    size = struct.unpack("<I", raw[12:16])[0]
    doc = json.loads(raw[20 : 20 + size])
    bin_len = struct.unpack("<I", raw[20 + size : 24 + size])[0]
    bin_start = 20 + size + 8  # header + json chunk header + json + bin chunk header
    return doc, bin_start, bin_len


def _accessor_view(doc, idx):
    a = doc["accessors"][idx]
    view = doc["bufferViews"][a["bufferView"]]
    return a, view


def scale_glb(src, dst, scale):
    """Uniformly scale a GLB about the origin: POSITION data, POSITION
    min/max, node translations, and inverse bind matrices conjugated by
    the scale (IBM' = S_s IBM S_s^-1: linear part unchanged, translation
    column x s). Rotations, normals, uvs, weights and animation channels
    are untouched (uniform scale preserves directions; intake/ship never
    read animations)."""
    raw = bytearray(open(src, "rb").read())
    doc, bin_start, bin_len = _glb_parts(raw)

    position_accessors = set()
    for mesh in doc.get("meshes", []):
        for prim in mesh.get("primitives", []):
            if "POSITION" in prim.get("attributes", {}):
                position_accessors.add(prim["attributes"]["POSITION"])
    ibm_accessors = set()
    for skin in doc.get("skins", []):
        if "inverseBindMatrices" in skin:
            ibm_accessors.add(skin["inverseBindMatrices"])

    def acc_rows(idx):
        a, view = _accessor_view(doc, idx)
        dtype = np.dtype(_DTYPES[a["componentType"]])
        width = _WIDTHS[a["type"]]
        elem = dtype.itemsize * width
        stride = view.get("byteStride", elem)
        start = bin_start + view.get("byteOffset", 0) + a.get("byteOffset", 0)
        n = a["count"]
        flat = np.frombuffer(raw, "u1", offset=start, count=stride * (n - 1) + elem)
        rows = np.lib.stride_tricks.as_strided(flat, (n, elem), (stride, 1)).copy()
        values = rows.view(dtype).reshape(n, width)
        return a, start, stride, elem, values

    def write_rows(start, stride, elem, dtype, values):
        values = np.ascontiguousarray(values, dtype=dtype)
        if stride == elem:
            raw[start : start + values.size * dtype.itemsize] = values.tobytes()
        else:
            view = np.lib.stride_tricks.as_strided(
                np.frombuffer(raw, "u1", offset=start, count=stride * (values.shape[0] - 1) + elem),
                (values.shape[0], elem), (stride, 1))
            view[:] = np.frombuffer(values.tobytes(), "u1").reshape(values.shape[0], elem)

    for idx in sorted(position_accessors):
        a, start, stride, elem, values = acc_rows(idx)
        if a["componentType"] != 5126 or a["type"] != "VEC3":
            raise SystemExit(f"stage.py: unsupported POSITION accessor {idx} "
                             f"(componentType {a['componentType']}, type {a['type']})")
        write_rows(start, stride, elem, np.dtype("<f4"), (values.astype(np.float64) * scale).astype("<f4"))
        if "min" in a:
            a["min"] = [float(v) * scale for v in a["min"]]
        if "max" in a:
            a["max"] = [float(v) * scale for v in a["max"]]

    for idx in sorted(ibm_accessors):
        a, start, stride, elem, values = acc_rows(idx)
        if a["componentType"] != 5126 or a["type"] != "MAT4":
            raise SystemExit(f"stage.py: unsupported IBM accessor {idx} "
                             f"(componentType {a['componentType']}, type {a['type']})")
        # IBM' = S_s @ IBM @ S_s^-1 (conjugation by the uniform scale): the
        # linear part is unchanged, the translation column (flat 12,13,14 per
        # column-major matrix) scales by s. Then jointWorld' @ IBM' maps the
        # scaled raw positions to exactly s x the original world positions.
        flat = values.astype(np.float64).reshape(-1)
        trans_idx = np.arange(12, flat.size, 16)[:, None] + np.array([0, 1, 2])[None, :]
        flat[trans_idx] *= scale
        write_rows(start, stride, elem, np.dtype("<f4"), flat.astype("<f4").reshape(values.shape))

    for node in doc.get("nodes", []):
        if "matrix" in node:
            raise SystemExit("stage.py: node with matrix transform is not supported for head scaling")
        if "translation" in node:
            node["translation"] = [float(v) * scale for v in node["translation"]]

    json_text = json.dumps(doc, separators=(",", ":"), ensure_ascii=True)
    json_bytes = json_text.encode("utf-8")
    json_bytes += b" " * ((4 - len(json_bytes) % 4) % 4)
    bin_bytes = bytes(raw[bin_start : bin_start + bin_len])
    bin_bytes += b"\x00" * ((4 - len(bin_bytes) % 4) % 4)
    total = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)
    out = bytearray()
    out += struct.pack("<4sII", b"glTF", 2, total)
    out += struct.pack("<I4s", len(json_bytes), b"JSON") + json_bytes
    out += struct.pack("<I4s", len(bin_bytes), b"BIN\x00") + bin_bytes
    with open(dst, "wb") as f:
        f.write(bytes(out))


def scale_cxrhair_bytes(data, factor):
    """Scale every metre quantity in a .cxrhair by `factor` (about the
    head-local origin). Children are guide-index triples rebuilt by the
    renderer from the guides, so only guide xyz, header width/frizz/bounds,
    LOD switch distances and SKUL centre/radii change."""
    if abs(factor - 1.0) < 1e-12:
        return bytes(data)
    arr = bytearray(data)
    if arr[:4] != b"CXRH":
        raise SystemExit("stage.py: not a .cxrhair file")
    _magic, _ver, guides_n, points_n, children_n, lods_n = struct.unpack_from("<4s5I", arr, 0)
    # header floats start at 24: base_width, tip_width, clump, frizz, lo(3), hi(3)
    for off in (24, 36, 40, 44, 48, 52, 56, 60):
        v = struct.unpack_from("<f", arr, off)[0]
        struct.pack_into("<f", arr, off, v * factor)
    g_off = 64
    g_count = guides_n * points_n * 4
    g = np.frombuffer(bytes(arr[g_off : g_off + g_count * 4]), "<f4").astype(np.float64).reshape(-1, 4)
    g[:, :3] *= factor
    arr[g_off : g_off + g_count * 4] = g.astype("<f4").tobytes()
    lod_off = g_off + g_count * 4 + children_n * 24
    for i in range(lods_n):
        # LOD_FMT "<3I3f": src, n, seg (12 bytes), width_scale, max_distance, dynamics.
        # Only max_distance (a metre quantity) scales; dynamics is an enum float.
        rec = lod_off + i * 24
        dist = struct.unpack_from("<f", arr, rec + 16)[0]
        if np.isfinite(dist):
            struct.pack_into("<f", arr, rec + 16, dist * factor)
    skul_off = lod_off + lods_n * 24
    if bytes(arr[skul_off : skul_off + 4]) == b"SKUL":
        # SKUL: "SKUL", centre xyz, radii xyz, hairline(16), tint
        for k in range(6):
            off = skul_off + 4 + k * 4
            v = struct.unpack_from("<f", arr, off)[0]
            struct.pack_into("<f", arr, off, v * factor)
    return bytes(arr)


def prepare(glb, work, groom_only=False, style_id=None):
    head = av_mod.intake(glb)
    radii = [float(v) for v in head.radii]
    mean_r = float(np.mean(radii))
    scale_up = CANONICAL_ADULT_MEAN_RADIUS_M / mean_r if mean_r > 0 else 1.0
    # CH4: the high ponytail stays withheld from children. When no age was
    # given at plan time, the measured head size decides here at run: a
    # child-sized head (scale_up over the threshold) refuses the style in
    # plain words instead of generating the fanned tail S1b measured.
    if style_id == "ponytail-high" and scale_up > CHILD_SCALE_THRESHOLD:
        raise SystemExit(
            "stage.py: the high ponytail is not offered to a child-sized head "
            f"(measured head scale-up {scale_up:.3f} > {CHILD_SCALE_THRESHOLD}); "
            "choose a mid or low ponytail, a bun, or a loose style instead"
        )
    # measuredScaleUp is the child/adult size ratio; generateScaleUp is the
    # scale of the space the generator builds in. They differ for gathered
    # child builds, which generate on the original GLB (below): finish must
    # undo generateScaleUp only. (S1 applied 1/scaleUp to groom-only builds
    # too, shrinking child gathered roots ~7.4 mm inside the skin.)
    if scale_up <= CHILD_SCALE_THRESHOLD:
        return {"applied": False, "scaleUp": scale_up, "measuredScaleUp": scale_up,
                "generateScaleUp": 1.0, "radii": radii, "avatarForGenerate": os.path.abspath(glb)}
    if groom_only:
        # Gathered (Blender) builds refuse a scaled GLB copy (measured: the
        # Blender body import disagrees with the scaled rig and tie
        # validation fails), while the same build on the original GLB
        # succeeds. Generate on the original actor in its own metres; the
        # groom is already in original-head space, so finish applies no
        # scale-back (generateScaleUp 1.0).
        return {"applied": False, "groomScaleOnly": True, "scaleUp": scale_up,
                "measuredScaleUp": scale_up, "generateScaleUp": 1.0,
                "radii": radii, "avatarForGenerate": os.path.abspath(glb)}
    os.makedirs(work, exist_ok=True)
    stem = os.path.splitext(os.path.basename(glb))[0]
    scaled = os.path.join(work, stem + ".scaled.glb")
    scale_glb(glb, scaled, scale_up)
    head2 = av_mod.intake(scaled)
    return {
        "applied": True,
        "scaleUp": scale_up,
        "measuredScaleUp": scale_up,
        "generateScaleUp": scale_up,
        "radii": radii,
        "scaledRadii": [float(v) for v in head2.radii],
        "avatarForGenerate": scaled,
    }


def finish(args):
    out = args.out
    hair_path = os.path.join(out, "hair.cxrhair")
    data = open(hair_path, "rb").read()
    # --scale-up is the GENERATION scale (prepare.generateScaleUp): 1.0 when
    # the generator built on the original GLB (adults, and gathered child
    # builds), measuredScaleUp only for a scaled-copy build. Undo exactly
    # that; anything else buries or floats the roots off the skin.
    measured_scale_up = getattr(args, "measured_scale_up", None)
    if measured_scale_up is None:
        measured_scale_up = args.scale_up
    applied = abs(args.scale_up - 1.0) > 1e-12
    if applied:
        data = scale_cxrhair_bytes(data, 1.0 / args.scale_up)
        with open(hair_path, "wb") as f:
            f.write(data)
    sha = hashlib.sha256(data).hexdigest()
    _magic, _ver, guides_n, _points, children_n, _lods = struct.unpack_from("<4s5I", data, 0)

    orig = os.path.abspath(args.glb)
    orig_bytes = open(orig, "rb").read()
    manifest_path = os.path.join(out, "manifest.json")
    manifest = json.load(open(manifest_path, encoding="utf-8"))
    manifest["avatar"] = {
        "path": orig,
        "sha256": hashlib.sha256(orig_bytes).hexdigest(),
        "bytes": len(orig_bytes),
    }
    manifest["station"] = {
        "stationId": "hair_generate",
        "styleId": args.style_id,
        "colourHex": args.colour,
        "seed": manifest.get("seed"),
        "headScaleUp": measured_scale_up,
        "generationScaleUp": args.scale_up,
        "headScalingApplied": applied,
        "generatorCall": "tools/openclinxr/asset-pipeline/hair/hairbox/generate.py (as-is)",
    }
    manifest["artifact"] = {"file": "hair.cxrhair", "bytes": len(data), "sha256": sha}
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=1, allow_nan=False)
        f.write("\n")

    head = av_mod.intake(orig)
    attach = hb._attach(head)
    head_to_model = np.array(attach["head_local_to_glb"], float)
    bone, bind, _triangles = ship.head_of(ship.Glb(orig), head_to_model)
    source = (manifest.get("entry") or {}).get("source") or (
        "hair_generate station via hairbox/generate.py")
    entry = {
        "file": "hair.cxrhair",
        "color": args.colour,
        "headBone": bone,
        "headLocalToBone": [round(float(x), 6) for x in (bind @ head_to_model).flatten()],
        "source": source,
    }
    if getattr(args, "brow_colour", None):
        entry["browColor"] = args.brow_colour
    with open(os.path.join(out, "strand-hair.json"), "w", encoding="utf-8") as f:
        json.dump({os.path.basename(orig): entry}, f, indent=2)
        f.write("\n")

    installed = False
    install_file = None
    if args.install == "true":
        # The one install path (ship.install_groom): groom file plus index
        # entry beside the GLB, colour included, in the shipped form.
        ship.install_groom(orig, data, entry)
        install_file = os.path.join(os.path.dirname(orig),
                                    os.path.splitext(os.path.basename(orig))[0] + ".cxrhair")
        installed = True

    return {
        "bytes": len(data),
        "sha256": sha,
        "guides": int(guides_n),
        "children": int(children_n),
        "headBone": bone,
        "installed": installed,
        "installFile": install_file,
        "scaleUp": measured_scale_up,
        "measuredScaleUp": measured_scale_up,
        "generationScaleUp": args.scale_up,
        "headScalingApplied": applied,
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("prepare")
    p.add_argument("--glb", required=True)
    p.add_argument("--work", required=True)
    p.add_argument("--groom-only", action="store_true")
    p.add_argument("--style-id", default=None)
    f = sub.add_parser("finish")
    f.add_argument("--glb", required=True)
    f.add_argument("--out", required=True)
    f.add_argument("--scale-up", type=float, required=True,
                   help="generation scale to undo (prepare.generateScaleUp)")
    f.add_argument("--measured-scale-up", type=float, default=None,
                   help="measured child/adult head ratio, recorded in the manifest")
    f.add_argument("--colour", required=True)
    f.add_argument("--brow-colour", default=None)
    f.add_argument("--install", choices=["true", "false"], required=True)
    f.add_argument("--style-id", required=True)
    args = ap.parse_args()
    if args.cmd == "prepare":
        print(json.dumps(prepare(args.glb, args.work, groom_only=args.groom_only, style_id=args.style_id)))
    else:
        print(json.dumps(finish(args)))


if __name__ == "__main__":
    main()
