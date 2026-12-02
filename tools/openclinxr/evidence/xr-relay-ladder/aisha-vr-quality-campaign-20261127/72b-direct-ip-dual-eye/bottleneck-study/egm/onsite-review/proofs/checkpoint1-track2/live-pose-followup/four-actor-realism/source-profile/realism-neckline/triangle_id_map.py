#!/usr/bin/env python3
"""triangle_id_map.py — shared derive handler for the neckline triangle-ID lane.

Single source of truth for the hidden-upper triangle -> flat display code
mapping used by BOTH the headed diagnostic (apply-neckline-triangle-id-overlay.mjs,
same constants duplicated in JS) and the CPU decode / candidate build:

  mesh 4 prim 1 (hidden_upper,      acc1647, 1781 tris) -> codes 1..1781
  mesh 4 prim 4 (hidden_upper.001,  acc1649,   33 tris) -> codes 1782..1814

  code = base + local_tri_id + 1,  base 0 for prim 1, 1781 for prim 4.
  rgb  = ((code >> 16) & 255, (code >> 8) & 255, code & 255).

Code 0 (black, background/clear) is never valid. The largest code is 1814 =
(0, 7, 22): small, dark, unambiguous. No palette entry collides with the
mid-class solids except pure blue (0,0,255) == code 255, which is exactly the
negative-control hook: the already-captured mid-class.a.png blue hidden
regions must decode to code 255 interior-unanimous on real headed pixels.

Ownership of every code resolves to (mesh 4, prim 1|4, indices accessor,
local tri id): geometry ownership is primitive-index credible, never a
coordinate guess. The candidate builder moves ONLY codes listed in an
explicit selection file; there is no coordinate-bound derivation here.
"""

PRIM1_TRIS = 1781
PRIM4_TRIS = 33
PRIM1_BASE = 0
PRIM4_BASE = PRIM1_TRIS
TOTAL_CODES = PRIM1_TRIS + PRIM4_TRIS  # 1814

MESH = 4
PRIM1 = 1
PRIM4 = 4
HIDDEN_ACC1, SKIN_ACC1 = 1647, 1648
HIDDEN_ACC2, SKIN_ACC2 = 1649, 1650
PAIRS = ((HIDDEN_ACC1, SKIN_ACC1), (HIDDEN_ACC2, SKIN_ACC2))

STOCK_ACTOR_SHA256 = "772f6fcf8f1b9a06a5f1f160e867abf0dea8f671067269570b71a6d993fbd4b0"


def code_to_rgb(code):
    """Global code (1..1814) -> (R, G, B) sRGB bytes."""
    return ((code >> 16) & 255, (code >> 8) & 255, code & 255)


def rgb_to_code(r, g, b):
    """(R, G, B) bytes -> global code, or None when outside the palette."""
    code = (int(r) << 16) | (int(g) << 8) | int(b)
    if 1 <= code <= TOTAL_CODES:
        return code
    return None


def ownership(code):
    """Global code -> (mesh, prim, hidden_acc, skin_acc, local_tri_id)."""
    if not 1 <= code <= TOTAL_CODES:
        raise ValueError(f"code out of palette: {code}")
    local = code - 1
    if local < PRIM1_TRIS:
        return {"mesh": MESH, "prim": PRIM1,
                "hidden_acc": HIDDEN_ACC1, "skin_acc": SKIN_ACC1,
                "local_tri_id": local}
    return {"mesh": MESH, "prim": PRIM4,
            "hidden_acc": HIDDEN_ACC2, "skin_acc": SKIN_ACC2,
            "local_tri_id": local - PRIM1_TRIS}


def srgb_to_linear(c):
    """sRGB 0..1 float -> linear float (matches THREE.ColorManagement)."""
    if c <= 0.04045:
        return c / 12.92
    return ((c + 0.055) / 1.055) ** 2.4


def check_mapping():
    """Math checksum: every code round-trips rgb/code and sRGB quantize."""
    seen = set()
    worst = 0
    for code in range(1, TOTAL_CODES + 1):
        r, g, b = code_to_rgb(code)
        assert rgb_to_code(r, g, b) == code, f"rgb roundtrip failed at {code}"
        assert (r, g, b) != (0, 0, 0), "palette hits background black"
        seen.add((r, g, b))
        for v in (r, g, b):
            lin = srgb_to_linear(v / 255.0)
            # forward quantize check: linearize then re-encode must hit v;
            # re-encode path (linear->sRGB):
            if lin <= 0.0031308:
                s = 12.92 * lin
            else:
                s = 1.055 * (lin ** (1.0 / 2.4)) - 0.055
            q = int(round(s * 255.0))
            worst = max(worst, abs(q - v))
            assert q == v, f"sRGB roundtrip failed at code {code} ch {v}: got {q}"
    assert len(seen) == TOTAL_CODES, "palette entries not unique"
    return {"total_codes": TOTAL_CODES, "unique": len(seen),
            "worst_quantize_err_LSB": worst, "background_reserved": True,
            "pure_blue_code": 255}


def validate_selection(doc):
    """Validate an explicit selection doc -> sorted unique code list.

    Accepted shapes:
      {"selected_codes": [int, ...]}            (preferred, global codes)
      {"selected_hidden_tri_ids": [...] }       (legacy name, same meaning)
    Refuses coordinate bounds, empty lists, out-of-palette codes.
    """
    if not isinstance(doc, dict):
        raise ValueError("selection must be a JSON object")
    for key in ("selected_codes", "selected_hidden_tri_ids"):
        if key in doc:
            codes = doc[key]
            break
    else:
        raise ValueError("selection needs 'selected_codes' (global 1..1814)")
    if not isinstance(codes, list) or not codes:
        raise ValueError("selection codes must be a non-empty list")
    if any(not isinstance(c, int) or isinstance(c, bool) for c in codes):
        raise ValueError("selection codes must be integers")
    if any(not 1 <= c <= TOTAL_CODES for c in codes):
        bad = [c for c in codes if not 1 <= c <= TOTAL_CODES][:8]
        raise ValueError(f"selection codes out of palette 1..{TOTAL_CODES}: {bad}")
    if len(set(codes)) != len(codes):
        raise ValueError("selection codes contain duplicates")
    return sorted(codes)


def split_by_prim(codes):
    """Sorted global codes -> {hidden_acc: sorted local tri ids} per pair."""
    out = {HIDDEN_ACC1: [], HIDDEN_ACC2: []}
    for code in codes:
        own = ownership(code)
        out[own["hidden_acc"]].append(own["local_tri_id"])
    return {k: sorted(v) for k, v in out.items() if v}
