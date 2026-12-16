#!/usr/bin/env python3
"""Child skin: computed natural skin for the clothed child patient GLB ($0).

The adult tool refuses under-18 and must keep refusing; this script is the
child's own route. No adult skin photo is used as a source: every texel is
computed from the GLB's own body mesh (positions, normals, UVs, bone weights,
morph targets), so no adult stubble, pores or wrinkles can carry over.

  mise exec -- python3 tools/openclinxr/asset-pipeline/skin/case-skin/child_skin.py \\
    --glb <in.glb> --out <out.glb> [--provenance in --output-provenance out] [--guide dir]

Only mpfb-peds-patient-child is accepted; any other basename exits non-zero
and writes nothing. Needs no Blender. Vectorised numpy; one run takes seconds.
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import inspect
import json
import re
import sys
from collections import deque
from pathlib import Path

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
CHILD_BASE_LAB = [70.0, 12.5, 21.0]
SIZE = 2048
PAD = 8
SEED = 20261214
LIP_LAB = [-7.0, 11.0, 1.0]
LIP_EDGE = 3.0  # texels of blur at the lip border
GARMENT_TAGS = ("cargo_pants", "t_shirt", "shoes")
RAY_M = 0.08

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
        fail("no makeclothes cargo_pants/t_shirt/shoes triangles found")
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


def compute_fields(doc: dict, bindata: bytes) -> dict:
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
    for side, sgn in (("L", 1), ("R", -1)):
        out_x = pos[eye_v & (pos[:, 0] * sgn > 0)][:, 0]
        outer = pos[eye_v & (pos[:, 0] * sgn > 0)][np.argmax(out_x * sgn)] \
            if (eye_v & (pos[:, 0] * sgn > 0)).any() else centres[side]
        cheek = (outer + corner[side]) / 2.0 + np.array([0.005 * sgn, -0.005, 0.0])
        g = gauss2(((pos - cheek) ** 2).sum(1), 0.022)
        lab[:, 1] += 5.0 * g
        lab[:, 0] += -2.0 * g
        g = gauss2(((pos - ear[side]) ** 2).sum(1), 0.015)
        lab[:, 1] += 5.0 * g
        lab[:, 0] += -2.0 * g
    lab[:, 1] += 2.5 * gauss2(((pos - nose_tip) ** 2).sum(1), 0.012)
    lab[:, 1] += 2.5 * gauss2(((pos - chin) ** 2).sum(1), 0.015)
    lab[:, 1] += 2.0 * up
    lab[:, 0] += -1.5 * up
    lab[:, 1] += 3.0 * fing
    lab[:, 1] += 2.0 * palm
    lab[:, 0] += 1.5 * palm
    lab[:, 0] += 0.35 * s12 + 0.35 * s35
    lab[:, 1] += 0.40 * t12 + 0.40 * t35

    lab += np.array([CHILD_BASE_LAB])
    return {"pos": pos, "uv": uv, "idx": idx, "w": w, "lab": lab, "region": region,
            "rnames": rnames, "oris": oris, "covered": covered, "cand": cand,
            "cheek": {s: ((pos[eye_v & (pos[:, 0] * (1 if s == 'L' else -1) > 0)][
                np.argmax(pos[eye_v & (pos[:, 0] * (1 if s == 'L' else -1) > 0)][:, 0]
                          * (1 if s == 'L' else -1))] + corner[s]) / 2.0
                if (eye_v & (pos[:, 0] * (1 if s == 'L' else -1) > 0)).any() else mouth_c)
                for s in ("L", "R")},
            "forehead": fore_c, "mouth": mouth_c, "corner": corner, "nose": nose_tip,
            "chin": chin, "ear": ear, "up": up, "fing": fing, "palm": palm,
            "eu": eu, "wids": wids}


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


def build_albedo(f: dict):
    from scipy import ndimage
    W, LAB, island = rasterize(f)
    LAB = LAB + lip_mask()[..., None] * np.array(LIP_LAB, np.float32)
    mask = W > 0.01
    if not mask.any():
        fail("exposed mask is empty")
    gain = np.clip(W / 0.25, 0, 1) * mask
    base = np.array([CHILD_BASE_LAB], np.float32)
    LAB = base + (LAB - base) * gain[..., None]
    rgb = L.to_rgb(LAB)
    u8 = np.clip(np.round(rgb * 255), 0, 255).astype(np.uint8)
    u8[~mask] = BASE_U8
    if not bool((u8[~mask] == BASE_U8).all()):
        fail("texels outside the exposed mask are not the flat base tone")
    ring = (ndimage.binary_dilation(island, iterations=PAD) > 0) & (island == 0)
    if ring.any():
        _, inds = ndimage.distance_transform_edt(island == 0, return_indices=True)
        u8[ring] = u8[inds[0][ring], inds[1][ring]]
    flat = ~(mask | ring)
    if not bool((u8[flat] == BASE_U8).all()):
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


def run(in_glb: Path, out_glb: Path, guide: Path | None = None) -> dict:
    base = in_glb.name[:-4] if in_glb.name.endswith(".glb") else in_glb.name
    if base not in ALLOWED:
        fail(f"{base} is not the child patient; refusing (adult tool keeps refusing under-18)")
    doc, bindata = EMBED.read_glb(in_glb)
    snap = {k: json.dumps(doc.get(k), sort_keys=True) for k in ("accessors", "meshes", "animations")}
    old_img = {i: EMBED.view_bytes(doc, bindata, im["bufferView"]) for i, im in enumerate(doc["images"])
               if im.get("bufferView") is not None}
    old_mats = json.loads(json.dumps(doc.get("materials")))
    _, _, midx = body_prim(doc)
    mat = doc["materials"][midx]
    tex = mat["pbrMetallicRoughness"]["baseColorTexture"]["index"]
    img_idx = doc["textures"][tex]["source"]

    f = compute_fields(doc, bindata)
    u8, W, island, mask, ring = build_albedo(f)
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
    ext = mat.setdefault("extensions", {}).setdefault("OPENCLINXR_skin_shade", {})
    ext["detailNormalStrength"] = 0
    ext["bodyDetailNormalStrength"] = 0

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
             "roughness": ROUGHNESS, "roughNote": ROUGH_NOTE}
    if guide is not None:
        guide.mkdir(parents=True, exist_ok=True)
        Image.fromarray((np.clip(W, 0, 1) * 255).astype(np.uint8), mode="L").save(guide / "exposed-weight.png")
    print(json.dumps({"exposed": stats["exposed"], "exposedVerts": stats["exposedVerts"],
                      "texels": stats["texels"], "padTexels": stats["padTexels"],
                      "cheekLab": stats["cheekLab"],
                      "foreheadLab": stats["foreheadLab"], "lipsLab": stats["lipsLab"],
                      "forearmLab": stats["forearmLab"], "roughness": ROUGHNESS,
                      "roughNote": ROUGH_NOTE}, sort_keys=True))
    return stats


def write_sidecar(prev_sidecar: Path, dest: Path, in_glb: Path, out_glb: Path) -> None:
    raw = out_glb.read_bytes()
    prev = json.loads(prev_sidecar.read_text()) if prev_sidecar.is_file() else {}
    entry = ALLOWED["mpfb-peds-patient-child"]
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
        "baseLab": CHILD_BASE_LAB,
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
    a = ap.parse_args()
    if bool(a.provenance) != bool(a.output_provenance):
        fail("--provenance and --output-provenance must be given together")
    run(Path(a.glb), Path(a.out), Path(a.guide) if a.guide else None)
    print(f"WROTE {a.out} sha={hashlib.sha256(Path(a.out).read_bytes()).hexdigest()[:12]}")
    if a.provenance:
        write_sidecar(Path(a.provenance), Path(a.output_provenance), Path(a.glb), Path(a.out))


if __name__ == "__main__":
    main()
