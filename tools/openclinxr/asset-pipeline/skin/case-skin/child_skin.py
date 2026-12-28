#!/usr/bin/env python3
"""Child skin: computed natural skin for any dressed case child GLB ($0).

The adult tool refuses under-18 and must keep refusing; this script is the
child's own route. No adult skin photo is used as a source at any age: every
texel is computed from the GLB's own body mesh (positions, normals, UVs, bone
weights, morph targets), so no adult stubble, pores or wrinkles can carry over.

  mise exec -- python3 tools/openclinxr/asset-pipeline/skin/case-skin/child_skin.py \\
    --glb <in.glb> --out <out.glb> [--phenotype case.json] \\
    [--provenance in --output-provenance out] [--guide dir]

With --phenotype (a flat phenotype dict, or {caseId, actorId, phenotype}),
age, sex, skin tone, hair colour and flush come from the case, never the
file name, and any dressed child GLB basename is accepted. Ages are 6 to
under 18 only: 5, 18+, a text age, null/missing and NaN all refuse and
write nothing. Without --phenotype the legacy Maya route is unchanged:
only mpfb-peds-patient-child is accepted, with her shipped case values
(age 8, warm_light_child, flush 0.05, light_brown hair), so her output
stays byte-identical. Needs no Blender. Vectorised numpy; seconds per run.

Tones are the adult route's anchors (pipeline/plan_from_case.py):
warm_light uses its ALBEDO_TONES override, warm_medium/medium_warm and
deep_warm use tone-report.json tone_anchors_Lab. warm_light_child has no
tone_anchors_Lab row (tone-anchor.py records that gap); it keeps this
tool's pre-existing chosen Lab below, marked chosen, not measured. Any
other tone refuses plainly: no tone is invented.

Case findings that show on skin: the schema (ActorPhenotypeSchema)
declares `flush` (number) and `age_wrinkle`; there is no pallor/cyanosis/
jaundice field. Flush is honoured the adult layers way
(skin/families/skin_layers.py: cheek/nose/ear redness weights = flush,
lip chroma scaled by 1+0.35*flush), renormalised at Maya's flush 0.05 so
her map is unchanged. age_wrinkle is ignored: no wrinkles at any child
age. There is no stubble term at any age 6-17 (stronger than "none
before 16").

Ages 13-17 (CH3, all chosen values, no cited measurement): a linear teen
ramp (age-12)/5 adds a little fine pore amplitude, lip contrast and brow
darkness (by hair colour) and eyelid-rim shading. Ages 6-12 add nothing,
so Maya (8) is unchanged. Skin under clothes carries plain tone only:
texels outside the exposed mask are the flat base tone (see the torso
test in test_child_skin.py).
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import inspect
import json
import math
import re
import sys
from collections import deque
from pathlib import Path
from typing import NamedTuple

import numpy as np

import cv2  # noqa: E402  (island fill)
from PIL import Image  # noqa: E402  (deterministic PNG bytes via EMBED.png_bytes)

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import build as BUILD  # noqa: E402  (nest_verbatim)
import embed_skin_glb as EMBED  # noqa: E402  (read_glb, write_glb, ...)
from lib import skinlib as L  # noqa: E402  (to_lab, to_rgb)
from ops import finish as FINISH  # noqa: E402  (adult matte stage)
from ops.lip_detail import vermilion_prior  # noqa: E402  (lip position)
from ops.face_sheen import TARGET as ADULT_SHEEN  # noqa: E402  (adult per-zone roughness)
from pipeline.plan_from_case import ALBEDO_TONES  # noqa: E402  (parent tone anchor)
from pipeline.regions import FACE_PREFIXES, NECK  # noqa: E402  (bone-name rules)

TOOL = "tools/openclinxr/asset-pipeline/skin/case-skin/child_skin.py"
ALLOWED = {"mpfb-peds-patient-child": {"caseId": "peds_asthma_parent_anxiety_v1",
                                       "actorId": "patient_maya_johnson_v1"}}
LICENSE = "CC0"

# Warm light child, a little lighter than the parent's 66, 14.6, 24.7.
# CHOSEN value (pre-existing): warm_light_child has no tone_anchors_Lab
# row in tone-report.json, so there is no measured anchor to use; this
# chosen value is what shipped Maya uses and it stays byte-identical.
CHILD_BASE_LAB = [70.0, 12.5, 21.0]
SIZE = 2048
PAD = 8
SEED = 20261214
LIP_LAB = [-7.0, 11.0, 1.0]
LIP_EDGE = 3.0  # texels of blur at the lip border
# Mesh-name fragments of garments that cover skin: the legacy Maya tags
# plus the CH2 child-marked garments (child_render_guard fragments:
# fisherman_sweater, straight_leg_jeans, classic_jeans). Maya's own
# female_tight_jeans mesh matches none of the new tags, so her garment
# set -- and her output -- is unchanged.
GARMENT_TAGS = ("cargo_pants", "fisherman_sweater", "straight_leg_jeans",
                "classic_jeans", "t_shirt", "shoes")
RAY_M = 0.08
REPO_ROOT = HERE.parents[4]
TONES_FILE = "tools/openclinxr/asset-pipeline/skin/families/tone-report.json"
TONE_ALIASES = {"medium_warm": "warm_medium"}  # plan_from_case.TONE_ALIASES
# Maya's flush is the calibration point: flush terms are differences from
# it, so her shipped map is unchanged (flush_extra == 0 for her case).
FLUSH_REFERENCE = 0.05
# CHOSEN hair-colour brow darkness weights (no cited measurement exists
# in the repo; missing/unknown hair colour uses the 0.5 default).
HAIR_DARKNESS = {"black": 1.0, "dark_brown": 0.9, "brown": 0.7,
                 "light_brown": 0.4, "blond": 0.25, "blonde": 0.25,
                 "red": 0.3, "gray": 0.5, "grey": 0.5}
DEFAULT_HAIR_DARKNESS = 0.5

assert ALBEDO_TONES["warm_light"] == [66.0, 14.6, 24.7], "parent anchor moved"

_m = re.search(r"--matte.*?default=([0-9.]+)", inspect.getsource(FINISH.main))
ADULT_MATTE = float(_m.group(1)) if _m else 0.16
_ADULT_FINAL = {k: v + ADULT_MATTE for k, v in ADULT_SHEEN.items()}
if max(_ADULT_FINAL.values()) - min(_ADULT_FINAL.values()) <= 0.1:
    ROUGHNESS = 0.62
    ROUGH_NOTE = "adult sheen+matte agree within 0.1, using 0.62"
else:
    ROUGHNESS = float(np.mean(list(_ADULT_FINAL.values())))
    ROUGH_NOTE = (f"adult sheen+matte spread {max(_ADULT_FINAL.values()) - min(_ADULT_FINAL.values()):.2f} "
                  f"> 0.1, using adult face mean {ROUGHNESS:.2f}")

BASE_RGB = tuple(int(v) for v in np.clip(np.round(L.to_rgb(
    np.array([[CHILD_BASE_LAB]], np.float32))[0, 0] * 255), 0, 255).astype(np.uint8))
BASE_U8 = np.array(BASE_RGB, np.uint8)


def fail(msg: str):
    raise SystemExit(f"child-skin: {msg}")


def age_classification(age: object) -> str:
    """The one age decision (child-safety.ts caseAgeClassification twin)."""
    if age is None:
        return "missing"
    if isinstance(age, bool) or not isinstance(age, (int, float)):
        return "invalid"
    if not math.isfinite(age):
        return "invalid"
    if age < 6:
        return "under_6"
    if age < 18:
        return "child"
    return "adult"


def validate_age(age: object) -> float:
    """Ages 6 to under 18 only; every other case refuses before any write."""
    cls = age_classification(age)
    if cls != "child":
        fail(f"age {age!r} is {cls}; child skin builds only ages 6 to under 18 "
             "(missing, text, null and NaN ages and under-6 children stay refused; "
             "18 and over uses the adult route)")
    return float(age)


_TONE_ANCHORS: dict | None = None


def tone_anchors_lab() -> dict:
    """Adult-route tone anchors: tone-report rows, warm_light albedo override
    (plan_from_case.ALBEDO_TONES), and the chosen child value (see above)."""
    global _TONE_ANCHORS
    if _TONE_ANCHORS is None:
        doc = json.loads((REPO_ROOT / TONES_FILE).read_text())["tone_anchors_Lab"]
        anchors = {k: [float(v) for v in val] for k, val in doc.items()
                   if k != "source" and isinstance(val, list)}
        anchors["warm_light"] = [float(v) for v in ALBEDO_TONES["warm_light"]]
        anchors["warm_light_child"] = list(CHILD_BASE_LAB)
        _TONE_ANCHORS = anchors
    return _TONE_ANCHORS


def tone_lab_for(token: object) -> tuple[str, tuple]:
    """(anchor token, Lab) for a case skin_tone, or refuse plainly."""
    if not isinstance(token, str) or not token.strip():
        fail(f"skin_tone {token!r} is missing or not text; no tone is invented "
             "and no tone anchor exists for it, refusing")
    anchor = TONE_ALIASES.get(token.strip(), token.strip())
    anchors = tone_anchors_lab()
    if anchor not in anchors:
        fail(f"skin_tone {token!r} has no tone anchor in {TONES_FILE} "
             "(warm_light_child uses the chosen child Lab [70.0, 12.5, 21.0]); refusing")
    return anchor, tuple(anchors[anchor])


def sex_of(phenotype: dict) -> str | None:
    """Sex from the case phenotype ('female' before 'male', as plan_from_case.sex).
    Maya's 'child' presentation carries no sex signal and stays None."""
    direct = phenotype.get("sex")
    if direct in ("female", "male"):
        return direct
    text = str(phenotype.get("gender_presentation") or "").lower()
    if "female" in text:
        return "female"
    if "male" in text:
        return "male"
    return None


class SkinParams(NamedTuple):
    age: float
    sex: str | None
    tone_token: str
    tone_anchor: str
    base_lab: tuple
    flush: float
    hair_color: str | None
    case_id: str = ""
    actor_id: str = ""

    @property
    def teen(self) -> float:
        """0 at 12 and under; linear ramp to 1 at 17 (CH3 chosen values)."""
        return 0.0 if self.age < 13 else min(1.0, (self.age - 12.0) / 5.0)

    @property
    def flush_extra(self) -> float:
        return self.flush - FLUSH_REFERENCE

    @property
    def base_u8(self) -> np.ndarray:
        return np.array(BASE_RGB_FOR(self.base_lab), np.uint8)


def BASE_RGB_FOR(lab) -> tuple:
    return tuple(int(v) for v in np.clip(np.round(
        L.to_rgb(np.array([[lab]], np.float32))[0, 0] * 255), 0, 255).astype(np.uint8))


def _flush_of(phenotype: dict) -> float:
    v = phenotype.get("flush", 0.0)
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        fail(f"flush {v!r} is not a usable number; refusing (no finding is invented)")
    return min(1.0, max(0.0, float(v)))  # chosen clamp; fixture flushes are 0.02-0.28


def params_from_phenotype(phenotype: dict, case_id: str = "", actor_id: str = "") -> SkinParams:
    """SkinParams from a case phenotype. age_wrinkle is never read: no
    wrinkles at any child age. Sex is recorded; it changes no texel
    (there is no stubble term at any age 6-17)."""
    age = validate_age(phenotype.get("age"))
    token = phenotype.get("skin_tone")
    anchor, lab = tone_lab_for(token)
    hair = phenotype.get("hair_color")
    return SkinParams(age=age, sex=sex_of(phenotype), tone_token=str(token).strip(),
                      tone_anchor=anchor, base_lab=lab, flush=_flush_of(phenotype),
                      hair_color=hair if isinstance(hair, str) and hair else None,
                      case_id=case_id, actor_id=actor_id)


def legacy_params() -> SkinParams:
    """Maya's shipped case values (pediatric-asthma-mod.ts): age 8,
    warm_light_child, flush 0.05, light_brown hair, no sex signal."""
    return SkinParams(age=8.0, sex=None, tone_token="warm_light_child",
                      tone_anchor="warm_light_child", base_lab=tuple(CHILD_BASE_LAB),
                      flush=0.05, hair_color="light_brown",
                      case_id=ALLOWED["mpfb-peds-patient-child"]["caseId"],
                      actor_id=ALLOWED["mpfb-peds-patient-child"]["actorId"])


def params_from_file(path: Path) -> SkinParams:
    doc = json.loads(Path(path).read_text())
    if isinstance(doc, dict) and isinstance(doc.get("phenotype"), dict):
        return params_from_phenotype(doc["phenotype"],
                                     str(doc.get("caseId") or ""),
                                     str(doc.get("actorId") or doc.get("id") or ""))
    if isinstance(doc, dict) and doc:
        return params_from_phenotype(doc)
    fail(f"phenotype file {path} carries no phenotype object")


def assert_paintable_material(mat: dict) -> None:
    """Materials whose name contains _hidden_ are never painted: the app
    hides them, and painting one shows skin the app hides."""
    name = str(mat.get("name") or "")
    if "_hidden_" in name:
        fail(f"skin material {name!r} contains _hidden_; refusing to paint it")


# --- glTF accessor reads (interleaved strides and sparse morphs) ---

_COMP = {5120: np.int8, 5121: np.uint8, 5122: np.int16,
         5123: np.uint16, 5125: np.uint32, 5126: np.float32}
_NCOMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def read_accessor(doc: dict, bindata: bytes, idx: int) -> np.ndarray:
    a = doc["accessors"][idx]
    dt, nc, n = _COMP[a["componentType"]], _NCOMP[a["type"]], a["count"]
    if a.get("bufferView") is None:
        out = np.zeros((n, nc), dtype=np.float64)
    else:
        v = doc["bufferViews"][a["bufferView"]]
        base = v.get("byteOffset", 0) + a.get("byteOffset", 0)
        raw = bindata[base:base + v["byteLength"]]
        item = np.dtype(dt).itemsize
        stride = v.get("byteStride", nc * item)
        if stride == nc * item:
            out = np.frombuffer(raw[:n * nc * item], dtype=dt).reshape(n, nc).astype(np.float64)
        else:
            rows = np.lib.stride_tricks.as_strided(
                np.frombuffer(raw, dtype=np.uint8), shape=(n, nc * item), strides=(stride, 1))
            out = rows.copy().view(dt).reshape(n, nc).astype(np.float64)
    sp = a.get("sparse")
    if sp:
        dense = np.zeros((n, nc), dtype=np.float64)
        if a.get("bufferView") is not None:
            dense = out
        ii = sp["indices"]
        iv = doc["bufferViews"][ii["bufferView"]]
        ibase = iv.get("byteOffset", 0) + ii.get("byteOffset", 0)
        idxs = np.frombuffer(bindata[ibase:ibase + sp["count"] * np.dtype(
            _COMP[ii["componentType"]]).itemsize],
            dtype=_COMP[ii["componentType"]]).astype(np.int64)
        vv = sp["values"]
        vb = doc["bufferViews"][vv["bufferView"]]
        vbase = vb.get("byteOffset", 0) + vv.get("byteOffset", 0)
        vals = np.frombuffer(bindata[vbase:vbase + sp["count"] * nc * np.dtype(dt).itemsize],
                             dtype=dt).reshape(sp["count"], nc).astype(np.float64)
        dense[idxs] = vals
        out = dense
    return out[:, 0] if nc == 1 else out


def body_prim(doc: dict):
    """(body mesh, its skin-material primitives, skin material index).

    Garment hide passes split the body into several primitives: the shipped
    child has 13, five of them skin-material over five vertex sets. All skin
    primitives are returned; compute_fields merges them into one surface."""
    meshes = [m for m in doc.get("meshes", [])
              if (m.get("name") or "").startswith("mpfb_") and m.get("name", "").endswith("_body")]
    if len(meshes) != 1:
        fail(f"expected 1 mpfb_*_body mesh, found {len(meshes)}")
    mat = EMBED.skin_material(doc)
    midx = doc["materials"].index(mat)
    prims = [p for p in meshes[0]["primitives"] if p.get("material") == midx]
    if not prims:
        fail("expected at least 1 textured skin primitive, found 0")
    return meshes[0], prims, midx


BODY_ATTRS = ("POSITION", "NORMAL", "TEXCOORD_0", "JOINTS_0", "WEIGHTS_0")


def merged_body(doc: dict, bindata: bytes) -> dict:
    """One vertex/index set over every skin primitive of the body.

    Primitives that share a vertex accessor set share its vertices once;
    each distinct set is appended in first-seen order and its indices offset."""
    _, prims, _ = body_prim(doc)
    bases: dict = {}
    parts = {k: [] for k in BODY_ATTRS}
    idx_all = []
    off = 0
    for p in prims:
        attr = p["attributes"]
        missing = [k for k in BODY_ATTRS if k not in attr]
        if missing or "indices" not in p:
            fail(f"skin primitive lacks {missing or ['indices']}")
        key = tuple(attr[k] for k in BODY_ATTRS)
        if key not in bases:
            bases[key] = off
            for k in BODY_ATTRS:
                parts[k].append(read_accessor(doc, bindata, attr[k]))
            off += len(parts["POSITION"][-1])
        idx_all.append(read_accessor(doc, bindata, p["indices"]).astype(np.int64).reshape(-1) + bases[key])
    out = {k: np.concatenate(v, axis=0) for k, v in parts.items()}
    out["indices"] = np.concatenate(idx_all)
    return out


def garment_tris(doc: dict, bindata: bytes) -> np.ndarray:
    all_t = []
    for m in doc.get("meshes", []):
        nm = (m.get("name") or "").lower()
        if "makeclothes" not in nm or not any(t in nm for t in GARMENT_TAGS):
            continue
        for p in m["primitives"]:
            if "POSITION" not in p.get("attributes", {}) or "indices" not in p:
                continue
            pos = read_accessor(doc, bindata, p["attributes"]["POSITION"])
            idx = read_accessor(doc, bindata, p["indices"]).astype(np.int64)
            all_t.append(pos[idx.reshape(-1, 3)])
    if not all_t:
        fail(f"no makeclothes garment triangles found (mesh name contains one of {GARMENT_TAGS})")
    return np.concatenate(all_t, axis=0).astype(np.float64)


# --- exposed mask: bone candidacy minus garment cover ---

def group_sum(wgt: np.ndarray, jidx: np.ndarray, names: list[str], prefs: tuple) -> np.ndarray:
    hit = np.zeros(len(names), bool)
    for i, nm in enumerate(names):
        if nm.startswith(prefs):
            hit[i] = True
    return (wgt * hit[jidx.astype(np.int64)]).sum(1)


def ray_covered(pos: np.ndarray, nrm: np.ndarray, tris: np.ndarray) -> np.ndarray:
    from scipy.spatial import cKDTree
    gv = tris.reshape(-1, 3)
    medge = float(np.linalg.norm(tris[:, [1, 2, 0]] - tris[:, [0, 1, 2]], axis=-1).max())
    tree = cKDTree(gv)
    hits = tree.query_ball_point(pos, RAY_M + medge + 0.005)
    owner = np.repeat(np.arange(len(tris)), 3)
    ln = np.linalg.norm(nrm, axis=1, keepdims=True)
    d = (nrm / np.maximum(ln, 1e-9)).astype(np.float64)
    o = (pos + d * 0.002).astype(np.float64)
    out = np.zeros(len(pos), bool)
    for i in range(len(pos)):
        if not hits[i]:
            continue
        tset = np.unique(owner[np.array(hits[i])])
        t = tris[tset]
        e1, e2 = t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]
        pv = np.cross(d[i], e2)
        det = np.einsum("ij,ij->i", e1, pv)
        ok = np.abs(det) > 1e-12
        inv = np.zeros_like(det)
        inv[ok] = 1.0 / det[ok]
        tv = o[i] - t[:, 0]
        u = np.einsum("ij,ij->i", tv, pv) * inv
        qv = np.cross(tv, e1)
        v = np.dot(qv, d[i]) * inv
        tt = np.einsum("ij,ij->i", e2, qv) * inv
        if bool(((ok) & (u >= 0) & (u <= 1) & (v >= 0) & (u + v <= 1)
                 & (tt > 0) & (tt <= RAY_M - 0.002)).any()):
            out[i] = True
    return out


def weld_ids(pos: np.ndarray):
    key = np.round(pos.astype(np.float64), 6)
    _, ids = np.unique(key, axis=0, return_inverse=True)
    return ids


def welded_edges(wids: np.ndarray, idx: np.ndarray):
    tri = wids[idx.reshape(-1, 3)]
    e = np.concatenate([tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]])
    e = np.sort(e, axis=1)
    return np.unique(e, axis=0)


def smooth_on_mesh(f: np.ndarray, wids: np.ndarray, eu: np.ndarray,
                   deg: np.ndarray, iters: int = 1) -> np.ndarray:
    nw = len(deg)
    fw = np.zeros(nw)
    np.add.at(fw, wids, f.astype(np.float64))
    cnt = np.zeros(nw)
    np.add.at(cnt, wids, 1)
    fw = fw / np.maximum(cnt, 1)
    for _ in range(iters):
        acc = np.zeros(nw)
        np.add.at(acc, eu[:, 0], fw[eu[:, 1]])
        np.add.at(acc, eu[:, 1], fw[eu[:, 0]])
        fw = (fw + acc / np.maximum(deg, 1)) / 2.0
    return fw[wids]


def compute_fields(doc: dict, bindata: bytes, params: SkinParams | None = None) -> dict:
    params = params or legacy_params()
    body = merged_body(doc, bindata)
    pos = body["POSITION"].astype(np.float64)
    nrm = body["NORMAL"].astype(np.float64)
    uv = body["TEXCOORD_0"].astype(np.float64)
    jidx = body["JOINTS_0"].astype(np.int64)
    wgt = body["WEIGHTS_0"].astype(np.float64)
    idx = body["indices"]
    skin = doc["skins"][0]
    nodes = doc["nodes"]
    names = [nodes[j].get("name", "") for j in skin["joints"]]
    n = len(pos)

    face = group_sum(wgt, jidx, names, FACE_PREFIXES)
    neck = group_sum(wgt, jidx, names, NECK)
    hand = group_sum(wgt, jidx, names, ("finger", "metacarpal", "wrist"))
    fore = group_sum(wgt, jidx, names, ("lowerarm",))
    leg = group_sum(wgt, jidx, names, ("lowerleg",))
    cand = (face >= 0.5) | (neck >= 0.5) | (hand >= 0.5) | (fore >= 0.5) | (leg >= 0.5)
    order = np.stack([face, neck, hand, fore, leg])
    region = np.argmax(order, axis=0)
    rnames = ["face", "neck", "hand", "forearm", "lowerleg"]

    tris = garment_tris(doc, bindata)
    covered = ray_covered(pos, nrm, tris)

    wids = weld_ids(pos)
    eu = welded_edges(wids, idx)
    nw = int(wids.max()) + 1
    deg = np.zeros(nw)
    np.add.at(deg, eu[:, 0], 1)
    np.add.at(deg, eu[:, 1], 1)
    cov_w = np.zeros(nw, bool)
    np.logical_or.at(cov_w, wids[covered], True)
    adj: list = [[] for _ in range(nw)]
    for a, b in eu.tolist():
        adj[a].append(b)
        adj[b].append(a)
    dil = set(np.flatnonzero(cov_w).tolist())
    for a in list(dil):
        dil.update(adj[a])
    dil = np.array(sorted(dil), dtype=np.int64)
    dist = np.full(nw, 99, np.int32)
    dist[dil] = 0
    q = deque(dil.tolist())
    while q:
        a = q.popleft()
        if dist[a] >= 3:
            continue
        for b in adj[a]:
            if dist[b] > dist[a] + 1:
                dist[b] = dist[a] + 1
                q.append(b)
    w = np.clip(dist[wids].astype(np.float64) / 3.0, 0, 1)
    w[~cand] = 0.0

    # landmarks from this mesh (glTF space: Y up, +Z forward)
    oris = group_sum(wgt, jidx, names, ("oris",))
    eye = group_sum(wgt, jidx, names, ("orbicularis03", "orbicularis04"))
    eye_v = eye >= 0.3
    lip_v = oris >= 0.3
    mouth_c = pos[lip_v].mean(0) if lip_v.any() else pos[cand].mean(0)
    eye_ref = pos[eye_v].mean(0) if eye_v.any() else mouth_c
    centres = {}
    for side, sgn in (("L", 1), ("R", -1)):
        m = eye_v & (pos[:, 0] * sgn > 0)
        centres[side] = pos[m].mean(0) if m.any() else eye_ref
    eye_y = float(np.mean([centres["L"][1], centres["R"][1]]))
    corner = {}
    for side, sgn in (("L", 1), ("R", -1)):
        m = lip_v & (pos[:, 0] * sgn > 0)
        corner[side] = pos[m][np.argmax(pos[m][:, 0] * sgn)] if m.any() else mouth_c

    def gauss2(d2, s):
        return np.exp(-0.5 * d2 / (s * s))

    nose = pos[(cand) & (np.abs(pos[:, 0]) < 0.015)
               & (pos[:, 1] > mouth_c[1]) & (pos[:, 1] < eye_y)]
    nose_tip = nose[np.argmax(nose[:, 2])] if len(nose) else mouth_c
    jaw = group_sum(wgt, jidx, names, ("jaw",))
    chin = pos[jaw >= 0.3].mean(0) if (jaw >= 0.3).any() else mouth_c + [0, -0.03, 0]
    head = group_sum(wgt, jidx, names, ("head",))
    ear = {}
    for side, sgn in (("L", 1), ("R", -1)):
        m = (head >= 0.5) & (pos[:, 0] * sgn > 0) & (pos[:, 1] > mouth_c[1] - 0.01) \
            & (pos[:, 1] < eye_y + 0.03)
        if m.sum() < 8:
            m = (head >= 0.5) & (pos[:, 0] * sgn > 0)
        xs = pos[m][:, 0] * sgn
        cut = np.quantile(xs, 0.95)
        sel = pos[m][xs >= cut]
        ear[side] = sel.mean(0) if len(sel) else pos[m].mean(0)
    fore_m = (face >= 0.5) & (np.abs(pos[:, 0]) < 0.03) & (pos[:, 1] > eye_y + 0.03)
    fore_c = pos[fore_m].mean(0) if fore_m.any() else pos[face >= 0.5].mean(0)

    up = np.zeros(n)
    for side, sgn in (("L", 1), ("R", -1)):
        m = eye_v & (pos[:, 0] * sgn > 0) & (pos[:, 1] > centres[side][1])
        up[m] = 1.0
    up = smooth_on_mesh(up, wids, eu, deg, 1)

    fing = np.clip(group_sum(wgt, jidx, names, ("finger",)), 0, 1)
    fing = smooth_on_mesh((fing >= 0.5).astype(np.float64), wids, eu, deg, 1)
    meta = group_sum(wgt, jidx, names, ("metacarpal",))
    palm = smooth_on_mesh(((meta >= 0.5) & (group_sum(
        wgt, jidx, names, ("finger",)) < 0.5)).astype(np.float64), wids, eu, deg, 1)

    rng = np.random.default_rng(SEED)
    ph = rng.uniform(0, 2 * np.pi, 12)
    s12 = (np.sin(2 * np.pi * (pos[:, 0] + pos[:, 1]) / 0.012 + ph[0])
           + np.sin(2 * np.pi * (pos[:, 1] + pos[:, 2]) / 0.012 + ph[1])
           + np.sin(2 * np.pi * (pos[:, 2] + pos[:, 0]) / 0.012 + ph[2])) / 3.0
    s35 = (np.sin(2 * np.pi * (pos[:, 0] + pos[:, 1]) / 0.035 + ph[3])
           + np.sin(2 * np.pi * (pos[:, 1] + pos[:, 2]) / 0.035 + ph[4])
           + np.sin(2 * np.pi * (pos[:, 2] + pos[:, 0]) / 0.035 + ph[5])) / 3.0
    t12 = (np.sin(2 * np.pi * (pos[:, 0] - pos[:, 2]) / 0.012 + ph[6])
           + np.sin(2 * np.pi * (pos[:, 1] - pos[:, 0]) / 0.012 + ph[7])
           + np.sin(2 * np.pi * (pos[:, 2] - pos[:, 1]) / 0.012 + ph[8])) / 3.0
    t35 = (np.sin(2 * np.pi * (pos[:, 0] - pos[:, 2]) / 0.035 + ph[9])
           + np.sin(2 * np.pi * (pos[:, 1] - pos[:, 0]) / 0.035 + ph[10])
           + np.sin(2 * np.pi * (pos[:, 2] - pos[:, 1]) / 0.035 + ph[11])) / 3.0

    lab = np.zeros((n, 3))
    cheek_g = np.zeros(n)
    ear_g = np.zeros(n)
    for side, sgn in (("L", 1), ("R", -1)):
        out_x = pos[eye_v & (pos[:, 0] * sgn > 0)][:, 0]
        outer = pos[eye_v & (pos[:, 0] * sgn > 0)][np.argmax(out_x * sgn)] \
            if (eye_v & (pos[:, 0] * sgn > 0)).any() else centres[side]
        cheek = (outer + corner[side]) / 2.0 + np.array([0.005 * sgn, -0.005, 0.0])
        g = gauss2(((pos - cheek) ** 2).sum(1), 0.022)
        cheek_g += g
        lab[:, 1] += 5.0 * g
        lab[:, 0] += -2.0 * g
        g = gauss2(((pos - ear[side]) ** 2).sum(1), 0.015)
        ear_g += g
        lab[:, 1] += 5.0 * g
        lab[:, 0] += -2.0 * g
    nose_g = gauss2(((pos - nose_tip) ** 2).sum(1), 0.012)
    lab[:, 1] += 2.5 * nose_g
    lab[:, 1] += 2.5 * gauss2(((pos - chin) ** 2).sum(1), 0.015)
    lab[:, 1] += 2.0 * up
    lab[:, 0] += -1.5 * up
    lab[:, 1] += 3.0 * fing
    lab[:, 1] += 2.0 * palm
    lab[:, 0] += 1.5 * palm
    lab[:, 0] += 0.35 * s12 + 0.35 * s35
    lab[:, 1] += 0.40 * t12 + 0.40 * t35

    # Brow band (above each eye centre) and eyelid rim (eye-weighted verts at
    # eye-centre height): fields the teen terms below shade. Computed for
    # every run; they only affect texels when their coefficient is non-zero.
    brow = np.zeros(n)
    rim = np.zeros(n)
    for side, sgn in (("L", 1), ("R", -1)):
        cy = centres[side][1]
        brow[(face >= 0.5) & (pos[:, 0] * sgn > 0)
             & (pos[:, 1] > cy + 0.015) & (pos[:, 1] < cy + 0.05)] = 1.0
        rim[eye_v & (pos[:, 0] * sgn > 0) & (np.abs(pos[:, 1] - cy) <= 0.01)] = 1.0
    brow = smooth_on_mesh(brow, wids, eu, deg, 1)
    rim = smooth_on_mesh(rim, wids, eu, deg, 1)

    # CH3 additive terms. Each is guarded on a non-zero coefficient, so the
    # legacy Maya parameters (teen 0, flush_extra 0) change not one texel.
    # Coefficients are the chosen values stated in the module docstring;
    # flush amounts follow the adult layers rule (cheek/nose +7, ear +6
    # per unit flush) as differences from Maya's flush 0.05.
    teen, fe = params.teen, params.flush_extra
    if teen:
        hair_dark = HAIR_DARKNESS.get(
            (params.hair_color or "").lower().replace(" ", "_"), DEFAULT_HAIR_DARKNESS)
        lab[:, 0] += teen * 0.20 * s12
        lab[:, 1] += teen * 0.20 * t12
        lab[:, 0] += -6.0 * teen * hair_dark * brow
        lab[:, 1] += -1.0 * teen * hair_dark * brow
        lab[:, 0] += -2.0 * teen * rim
        lab[:, 1] += 1.5 * teen * rim
    if fe:
        lab[:, 1] += 7.0 * fe * cheek_g
        lab[:, 1] += 7.0 * fe * nose_g
        lab[:, 1] += 6.0 * fe * ear_g

    lab += np.array([params.base_lab])
    return {"pos": pos, "uv": uv, "idx": idx, "w": w, "lab": lab, "region": region,
            "rnames": rnames, "oris": oris, "covered": covered, "cand": cand,
            "cheek": {s: ((pos[eye_v & (pos[:, 0] * (1 if s == 'L' else -1) > 0)][
                np.argmax(pos[eye_v & (pos[:, 0] * (1 if s == 'L' else -1) > 0)][:, 0]
                          * (1 if s == 'L' else -1))] + corner[s]) / 2.0
                if (eye_v & (pos[:, 0] * (1 if s == 'L' else -1) > 0)).any() else mouth_c)
                for s in ("L", "R")},
            "forehead": fore_c, "mouth": mouth_c, "corner": corner, "nose": nose_tip,
            "chin": chin, "ear": ear, "up": up, "fing": fing, "palm": palm,
            "eu": eu, "wids": wids, "cheek_g": cheek_g, "ear_g": ear_g,
            "nose_g": nose_g, "brow": brow, "rim": rim,
            "teen": teen, "flush_extra": fe, "params": params}


def rasterize(f: dict):
    S = SIZE
    uv = f["uv"]
    px = uv * S  # glTF UV origin is the top-left texel
    tris = f["idx"].reshape(-1, 3)
    W = np.zeros((S, S), np.float32)
    LAB = np.zeros((S, S, 3), np.float32)
    island = np.zeros((S, S), np.uint8)
    wv, labv = f["w"], f["lab"].astype(np.float32)
    for t in tris.tolist():
        p = px[np.array(t)]
        if (wv[np.array(t)] > 0.01).any():
            x0, y0 = max(0, int(p[:, 0].min())), max(0, int(p[:, 1].min()))
            x1, y1 = min(S, int(p[:, 0].max()) + 2), min(S, int(p[:, 1].max()) + 2)
            if x1 <= x0 or y1 <= y0:
                continue
            xs, ys = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5)
            d = (ys - p[0, 1]) * (p[1, 0] - p[0, 0]) - (xs - p[0, 0]) * (p[1, 1] - p[0, 1])
            d1 = (ys - p[1, 1]) * (p[2, 0] - p[1, 0]) - (xs - p[1, 0]) * (p[2, 1] - p[1, 1])
            d2 = (ys - p[2, 1]) * (p[0, 0] - p[2, 0]) - (xs - p[2, 0]) * (p[0, 1] - p[2, 1])
            area = (p[1, 0] - p[0, 0]) * (p[2, 1] - p[0, 1]) - (p[2, 0] - p[0, 0]) * (p[1, 1] - p[0, 1])
            if abs(area) < 1e-12:
                continue
            s = np.sign(area)
            inside = (d * s >= 0) & (d1 * s >= 0) & (d2 * s >= 0)
            if not inside.any():
                continue
            b0 = d1 * s / abs(area)
            b1 = d2 * s / abs(area)
            b2 = 1 - b0 - b1
            B = np.stack([b0, b1, b2], -1)
            vv = np.array(t)
            W[y0:y1, x0:x1][inside] = B[inside] @ wv[vv]
            LAB[y0:y1, x0:x1][inside] = B[inside] @ labv[vv]
        cv2.fillPoly(island, [np.round(p * 4).astype(np.int32)], 1, lineType=8, shift=2)
    return W, LAB, island


def lip_mask() -> np.ndarray:
    """Red-lip position on the shared hm08 UV layout: a position mask, no skin colour or texture."""
    full = vermilion_prior((0, 0, L.ATLAS, L.ATLAS))
    soft = cv2.GaussianBlur(full, (0, 0), LIP_EDGE * L.ATLAS / SIZE)
    return cv2.resize(soft, (SIZE, SIZE), interpolation=cv2.INTER_AREA)


def build_albedo(f: dict, params: SkinParams | None = None):
    from scipy import ndimage
    params = params or f.get("params") or legacy_params()
    W, LAB, island = rasterize(f)
    # Lip lab: the shipped delta, plus guarded CH3 extras (teen contrast and
    # the adult lip flush multiplier renormalised at Maya's flush).
    lip_lab = np.array(LIP_LAB, np.float32)
    teen, fe = params.teen, params.flush_extra
    if teen or fe:
        extra = np.array([-1.0 * teen,
                          2.0 * teen + LIP_LAB[1] * 0.35 * fe / (1 + 0.35 * FLUSH_REFERENCE),
                          0.0], np.float32)
        lip_lab = lip_lab + extra
    LAB = LAB + lip_mask()[..., None] * lip_lab
    mask = W > 0.01
    if not mask.any():
        fail("exposed mask is empty")
    gain = np.clip(W / 0.25, 0, 1) * mask
    base = np.array([params.base_lab], np.float32)
    LAB = base + (LAB - base) * gain[..., None]
    rgb = L.to_rgb(LAB)
    u8 = np.clip(np.round(rgb * 255), 0, 255).astype(np.uint8)
    base_u8 = params.base_u8
    u8[~mask] = base_u8
    if not bool((u8[~mask] == base_u8).all()):
        fail("texels outside the exposed mask are not the flat base tone")
    ring = (ndimage.binary_dilation(island, iterations=PAD) > 0) & (island == 0)
    if ring.any():
        _, inds = ndimage.distance_transform_edt(island == 0, return_indices=True)
        u8[ring] = u8[inds[0][ring], inds[1][ring]]
    flat = ~(mask | ring)
    if not bool((u8[flat] == base_u8).all()):
        fail("texels outside the exposed mask and its padding are not the flat base tone")
    return u8, W, island, mask, ring


def sample_lab(u8: np.ndarray, uv_pt: np.ndarray, mask: np.ndarray) -> list:
    S = SIZE
    x = int(np.clip(uv_pt[0] * S, 5, S - 6))
    y = int(np.clip(uv_pt[1] * S, 5, S - 6))
    win = u8[y - 4:y + 5, x - 4:x + 5].reshape(-1, 3)
    m = mask[y - 4:y + 5, x - 4:x + 5].reshape(-1)
    sel = win[m] if m.any() else win
    return [round(float(v), 2) for v in L.to_lab(sel.mean(0, keepdims=True) / 255.0)[0]]


def clear_pore_detail(mat):
    """No adult pore detail on a child, in a block the app can still load.

    A freshly baked body has no skin block and so no pore detail: leave it so.
    The app's loader refuses a block without its curvature map, and refuses a
    strength whose detail map is not declared, so neither is ever written.
    """
    shade = mat.get("extensions", {}).get("OPENCLINXR_skin_shade")
    if shade is None:
        return
    for texture, strength in (("detailNormalTexture", "detailNormalStrength"),
                              ("bodyDetailNormalTexture", "bodyDetailNormalStrength")):
        if texture in shade:
            shade[strength] = 0
        else:
            shade.pop(strength, None)


def run(in_glb: Path, out_glb: Path, guide: Path | None = None,
        params: SkinParams | None = None) -> dict:
    # Phenotype route (params given): any dressed child GLB basename; age,
    # sex and tone were validated from the case before anything is written.
    # Legacy route (no params): Maya only, her shipped case values.
    legacy = params is None
    params = params or legacy_params()
    base = in_glb.name[:-4] if in_glb.name.endswith(".glb") else in_glb.name
    if legacy and base not in ALLOWED:
        fail(f"{base} is not the child patient; refusing (adult tool keeps refusing under-18; "
             "pass --phenotype <case.json> for another case child)")
    doc, bindata = EMBED.read_glb(in_glb)
    snap = {k: json.dumps(doc.get(k), sort_keys=True) for k in ("accessors", "meshes", "animations")}
    old_img = {i: EMBED.view_bytes(doc, bindata, im["bufferView"]) for i, im in enumerate(doc["images"])
               if im.get("bufferView") is not None}
    old_mats = json.loads(json.dumps(doc.get("materials")))
    _, _, midx = body_prim(doc)
    mat = doc["materials"][midx]
    assert_paintable_material(mat)
    tex = mat["pbrMetallicRoughness"]["baseColorTexture"]["index"]
    img_idx = doc["textures"][tex]["source"]

    f = compute_fields(doc, bindata, params)
    u8, W, island, mask, ring = build_albedo(f, params)
    png = EMBED.png_bytes(Image.fromarray(u8))

    seg = {j: EMBED.view_bytes(doc, bindata, j) for j in range(len(doc["bufferViews"]))}
    old_seg = dict(seg)
    bv_img = doc["images"][img_idx]["bufferView"]
    others_bv = {doc["images"][i].get("bufferView") for i in range(len(doc["images"])) if i != img_idx}
    if bv_img in others_bv:
        fail("baseColor image shares a bufferView")
    seg[bv_img] = png
    order = sorted(range(len(doc["bufferViews"])), key=lambda j: doc["bufferViews"][j].get("byteOffset", 0))
    new_bin = bytearray()
    for j in order:
        new_bin += b"\x00" * (-len(new_bin) % 4)
        doc["bufferViews"][j]["byteOffset"], doc["bufferViews"][j]["byteLength"] = len(new_bin), len(seg[j])
        new_bin += seg[j]
    doc["buffers"][0]["byteLength"] = len(new_bin)

    pbr = mat.setdefault("pbrMetallicRoughness", {})
    pbr["roughnessFactor"], pbr["metallicFactor"] = ROUGHNESS, 0.0
    for k in ("metallicRoughnessTexture", "normalTexture", "occlusionTexture"):
        mat.pop(k, None)
        pbr.pop(k, None)
    clear_pore_detail(mat)

    out_glb.parent.mkdir(parents=True, exist_ok=True)
    EMBED.write_glb(out_glb, doc, bytes(new_bin))

    doc2, bin2 = EMBED.read_glb(out_glb)
    for i, b in old_img.items():
        if i != img_idx:
            bv = doc2["images"][i].get("bufferView")
            assert bv is not None and EMBED.view_bytes(doc2, bin2, bv) == b, f"image {i} changed"
    for j, b in old_seg.items():
        if j != bv_img:
            assert EMBED.view_bytes(doc2, bin2, j) == b, f"bufferView {j} changed"
    for k, v in snap.items():
        assert json.dumps(doc2.get(k), sort_keys=True) == v, f"{k} changed"
    for i, m in enumerate(doc2.get("materials", [])):
        if i != midx:
            assert m == old_mats[i], f"material {i} changed"
    assert "normalTexture" not in doc2["materials"][midx], "normal map present"
    assert "metallicRoughnessTexture" not in doc2["materials"][midx].get(
        "pbrMetallicRoughness", {}), "roughness texture present"

    uv = f["uv"]
    lips = np.argwhere(lip_mask() > 0.9)
    lip_uv = (lips[len(lips) // 4][::-1] + 0.5) / SIZE
    stats = {"exposed": {r: int(((f["w"] >= 0.5) & (f["region"] == i)).sum())
                                for i, r in enumerate(f["rnames"])},
             "exposedVerts": int((f["w"] >= 0.5).sum()),
             "texels": int(mask.sum()),
             "padTexels": int(ring.sum()),
             "cheekLab": sample_lab(u8, uv[np.argmin(
                 ((f["pos"] - f["cheek"]["L"]) ** 2).sum(1))], mask),
             "foreheadLab": sample_lab(u8, uv[np.argmin(
                 ((f["pos"] - f["forehead"]) ** 2).sum(1))], mask),
             "lipsLab": sample_lab(u8, lip_uv, mask),
             "forearmLab": sample_lab(u8, uv[(f["region"] == 3)][0]
                                      if (f["region"] == 3).any() else uv[0], mask),
             "roughness": ROUGHNESS, "roughNote": ROUGH_NOTE,
             "age": params.age, "sex": params.sex, "skinTone": params.tone_token,
             "toneAnchor": params.tone_anchor, "baseLab": list(params.base_lab),
             "flush": params.flush, "hairColor": params.hair_color,
             "teen": params.teen, "caseId": params.case_id, "actorId": params.actor_id}
    if guide is not None:
        guide.mkdir(parents=True, exist_ok=True)
        Image.fromarray((np.clip(W, 0, 1) * 255).astype(np.uint8), mode="L").save(guide / "exposed-weight.png")
    print(json.dumps({"exposed": stats["exposed"], "exposedVerts": stats["exposedVerts"],
                      "texels": stats["texels"], "padTexels": stats["padTexels"],
                      "cheekLab": stats["cheekLab"],
                      "foreheadLab": stats["foreheadLab"], "lipsLab": stats["lipsLab"],
                      "forearmLab": stats["forearmLab"], "roughness": ROUGHNESS,
                      "roughNote": ROUGH_NOTE, "age": stats["age"], "sex": stats["sex"],
                      "skinTone": stats["skinTone"], "toneAnchor": stats["toneAnchor"],
                      "baseLab": stats["baseLab"], "flush": stats["flush"],
                      "hairColor": stats["hairColor"], "teen": stats["teen"]},
                      sort_keys=True))
    return stats


def write_sidecar(prev_sidecar: Path, dest: Path, in_glb: Path, out_glb: Path,
                  params: SkinParams | None = None) -> None:
    raw = out_glb.read_bytes()
    prev = json.loads(prev_sidecar.read_text()) if prev_sidecar.is_file() else {}
    params = params or legacy_params()
    entry = {"caseId": params.case_id, "actorId": params.actor_id}
    level = {
        "correctedBy": TOOL,
        "correctedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "recordedBefore": {
            "outputSha256": prev.get("outputSha256"),
            "outputBytes": prev.get("outputBytes"),
            "byteLineage": prev.get("byteLineage"),
        },
        "preImageSha256": hashlib.sha256(in_glb.read_bytes()).hexdigest(),
        "preImageBytes": in_glb.stat().st_size,
        "derivationArgv": ["mise", "exec", "--", "python3", TOOL, "--glb", "{pre}", "--out", "{out}"],
        "reproduction": "byte-identical to the shipped file",
        "why": f"child-skin computed natural skin for {entry['caseId']}/{entry['actorId']}; no photo sources",
        "cc0Sources": [],
        "license": LICENSE,
    }
    sc = dict(prev)
    sc["outputSha256"] = hashlib.sha256(raw).hexdigest()
    sc["outputBytes"] = len(raw)
    sc["byteLineage"] = level
    sc["childSkin"] = {
        "tool": TOOL,
        "caseId": entry["caseId"],
        "actorId": entry["actorId"],
        "license": LICENSE,
        "cc0Sources": [],
        "maps": "albedo",
        "size": SIZE,
        "roughness": ROUGHNESS,
        "baseLab": list(params.base_lab),
        "age": params.age,
        "sex": params.sex,
        "skinTone": params.tone_token,
        "toneAnchor": params.tone_anchor,
        "flush": params.flush,
        "hairColor": params.hair_color,
        "teen": params.teen,
    }
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        before = prev_sidecar.read_text() if prev_sidecar.is_file() else ""
        m = re.search(r"\n( +)\"", before)
        indent = len(m.group(1)) if m else 2
    except OSError:
        indent = 2
    dest.write_text(BUILD.nest_verbatim(json.dumps(sc, indent=indent, ensure_ascii=False) + "\n", before, sc))
    print(f"SIDECAR {dest}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--glb", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--provenance", default=None)
    ap.add_argument("--output-provenance", default=None)
    ap.add_argument("--guide", default=None)
    ap.add_argument("--phenotype", default=None,
                    help="case phenotype JSON (flat, or {caseId, actorId, phenotype}); "
                         "age/sex/tone/flush/hair come from it, any child GLB basename accepted")
    a = ap.parse_args()
    if bool(a.provenance) != bool(a.output_provenance):
        fail("--provenance and --output-provenance must be given together")
    # Phenotype validation (age limits, tone anchor) happens here, before
    # run() reads or writes anything, so a refusal writes nothing.
    params = params_from_file(Path(a.phenotype)) if a.phenotype else None
    run(Path(a.glb), Path(a.out), Path(a.guide) if a.guide else None, params)
    print(f"WROTE {a.out} sha={hashlib.sha256(Path(a.out).read_bytes()).hexdigest()[:12]}")
    if a.provenance:
        write_sidecar(Path(a.provenance), Path(a.output_provenance), Path(a.glb), Path(a.out), params)


if __name__ == "__main__":
    main()
