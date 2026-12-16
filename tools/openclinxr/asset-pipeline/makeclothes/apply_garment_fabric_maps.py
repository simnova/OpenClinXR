#!/usr/bin/env python3
"""Bake CC0 PBR fabric maps onto every cast garment material (post-refit, post-export).

In-place byte patch of the GLB (pattern: apply_hair_material_maps.py; never a NodeIO
write, which drops OPENCLINXR_* extensions). Geometry, skinning, morphs, animations and
every pre-existing bufferView byte are untouched: new images are appended to the BIN.

For each garment material named in FABRICS (matched by substring of the material name):

- case colour: the colour the shipped material renders, i.e. its baseColorFactor (the
  blueprint palette, automate_blender._FABRIC_PALETTE_KIND_COLORS) times the linear mean of
  its baseColorTexture over the texels its UVs cover, if it has one (fleet fold convention,
  attach-weave-base-color-textures.ts). The baked albedo keeps that mean exactly.
- fabric: a Poly Haven CC0 scan (fabric-sources.manifest.json pins URL, licence, sha256 and
  the scan's physical size). The scan is sampled TRIPLANAR on the bind-pose surface at its
  real size (the scan's millimetres, not the garment's UV scale), so weave pitch is the same
  on every panel however the UV islands are stretched, overlapped or mirrored.
- seams and hems: 3D distance from each texel to the garment's UV-cut edges (seams) and
  open mesh-boundary edges (hems, cuffs, necklines, front openings) drives a height profile
  (seam valley, seam allowance ridge, topstitch dashes, hem double layer and fold roll).
  Its gradient perturbs the normal; its valley darkens the occlusion map.
- output, in the garment's own UV atlas: albedo (sRGB), tangent-space normal (glTF / OpenGL
  +Y), ORM (R occlusion, G roughness, B metal 0). JPEG q95 4:4:4. Resolution is the
  smallest power of two giving >= MIN_PX_PER_MM at the garment's median UV density,
  capped at 4096.
- material: baseColorTexture, normalTexture, occlusionTexture, metallicRoughnessTexture
  wired; baseColorFactor white (alpha kept); roughnessFactor 1; metallicFactor 0.
  keep_albedo fabrics (authored denim atlases) keep their baseColorTexture and factor.

Unique UVs: a garment whose UVs overlap asymmetrically on more than UNIQUE_UV_OVERLAP of its
texels (the lab coat, a gown, the physician's scrub pants), or that has no TEXCOORD_0, cannot
carry location-specific maps: every texel would be shown on several distant panels, warped by
each one's parametrization. Such a primitive gets a Blender Smart UV Project layout
(unwrap_garment_uv_blender.py) and its vertices are split along the new island borders. Every
vertex attribute row is copied unchanged from its source vertex (positions, normals, joints,
weights, morph deltas), so the posed surface is identical; only the row count and the index
buffer change. A garment that had UVs keeps them in TEXCOORD_0 (MakeClothes binding checks
match through them) and its fabric maps read the new layout from TEXCOORD_1 (texCoord 1); a
garment that had none gets the layout as TEXCOORD_0. Sewing seams are still read from the
original UV cuts.

Deterministic: no RNG, fixed resampling, fixed JPEG encoder settings; the Pillow version is
recorded in the stage record. A material that already carries a normalTexture is refused
(no stacked bake) unless --rebake is passed, in which case the previous fabric maps are
replaced.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import struct
import sys
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))
from apply_actor_hair_colour import encode_glb, parse_glb, sha_bytes  # noqa: E402

sys.path.insert(1, str(_HERE.parent / "skin" / "case-skin"))
from build import nest_verbatim  # noqa: E402

STAGE = "garment_fabric_maps_post_export_v1"
TOOL = "tools/openclinxr/asset-pipeline/makeclothes/apply_garment_fabric_maps.py"
REPO_ROOT = Path(__file__).resolve().parents[4]
MANIFEST = _HERE / "fabric-sources.manifest.json"
DEFAULT_CACHE = Path("/Volumes/files/src/openclinxr/.openclinxr-local/provider-cache/fabric/polyhaven")
IMAGE_PREFIX = "openclinxr_fabric_"
MIN_PX_PER_MM = 2.0
MAX_RES = 4096
MIN_RES = 1024
JPEG_QUALITY = 95
TRIPLANAR_SHARPNESS = 6.0


@dataclass(frozen=True)
class Seams:
    """Height profile parameters, millimetres."""

    seam_valley_mm: float = 0.7
    seam_valley_sigma_mm: float = 1.3
    allowance_mm: float = 8.0
    allowance_height_mm: float = 0.45
    seam_stitch_rows_mm: tuple[float, ...] = ()
    hem_width_mm: float = 20.0
    hem_height_mm: float = 0.45
    hem_roll_mm: float = 2.5
    hem_stitch_rows_mm: tuple[float, ...] = (17.0,)
    stitch_depth_mm: float = 0.3
    stitch_sigma_mm: float = 0.45
    stitch_period_mm: float = 3.0
    stitch_duty: float = 0.62
    seam_ao: float = 0.35


@dataclass(frozen=True)
class Fabric:
    kind: str
    source: str
    albedo_contrast: float
    normal_strength: float
    roughness_mean: float
    roughness_contrast: float
    ao_strength: float
    seams: Seams = field(default_factory=Seams)
    keep_albedo: bool = False
    # Second octave: the same scan magnified macro_scale times. The scan at its true size puts
    # thread pitch (0.2-0.5 mm) below one screen pixel at 1 m (about 0.7 mm in a 40 degree,
    # 1000 px view), so on its own it renders as flat colour. The magnified octave is the
    # visible cloth grain; the true-size octave keeps the micro sheen.
    macro_scale: float = 5.0
    macro_albedo: float = 1.0
    macro_normal: float = 1.0
    # Carry dark painted lines (stitched pockets, plackets) from the shipped atlas into the
    # normal and AO. Off for knit atlases, whose speckle the line detector reads as stitching.
    painted_lines: bool = True


TWILL_COAT = Fabric(
    "cotton_twill_coat", "terlenka", 1.0, 0.6, 0.80, 0.8, 0.6,
    Seams(seam_stitch_rows_mm=(6.0,), hem_width_mm=28.0, hem_stitch_rows_mm=(25.0,)),
    macro_scale=3.0, macro_albedo=1.0, macro_normal=0.6,
)
POPLIN_SCRUBS = Fabric(
    "poly_cotton_scrubs", "stretch_poplin", 1.0, 0.6, 0.70, 0.8, 0.6,
    Seams(seam_stitch_rows_mm=(5.0,), hem_width_mm=22.0, hem_stitch_rows_mm=(19.0,)),
    macro_scale=5.0, macro_albedo=1.4, macro_normal=1.4,
)
JERSEY_TEE = Fabric(
    "cotton_jersey_tshirt", "cotton_jersey", 1.0, 0.6, 0.88, 0.6, 0.6,
    Seams(seam_valley_mm=0.5, allowance_height_mm=0.3, hem_width_mm=18.0, hem_stitch_rows_mm=(9.0, 15.0)),
    # The scan's slubs magnified 4x read as stains in albedo; the knit stays in the normal.
    macro_scale=4.0, macro_albedo=0.3, macro_normal=1.4,
    painted_lines=False,
)
GOWN = Fabric(
    "cotton_gown", "rough_linen", 1.0, 0.6, 0.85, 0.7, 0.6,
    Seams(hem_width_mm=15.0, hem_stitch_rows_mm=(12.0,)),
    macro_scale=3.0, macro_albedo=1.0, macro_normal=1.2,
)
# Casual cotton trousers (the peds parent's cargo pants in the blueprint's muted rose).
TWILL_TROUSERS = Fabric(
    "cotton_twill_trousers", "terlenka", 1.0, 0.7, 0.82, 0.8, 0.6,
    Seams(seam_stitch_rows_mm=(5.0, 11.0), hem_width_mm=22.0, hem_stitch_rows_mm=(19.0,)),
    macro_scale=3.0, macro_albedo=1.0, macro_normal=0.8,
)
DENIM = Fabric(
    "denim", "denim_fabric_03", 1.0, 0.8, 0.86, 0.6, 0.6,
    Seams(seam_valley_mm=0.8, seam_stitch_rows_mm=(4.0, 10.0), hem_width_mm=20.0, hem_stitch_rows_mm=(17.0,)),
    keep_albedo=True, macro_scale=4.0, macro_albedo=0.0, macro_normal=1.2,
)

# Material-name substring -> fabric. Order matters: the first match wins.
FABRICS: tuple[tuple[str, Fabric], ...] = (
    ("lab_coat", TWILL_COAT),
    ("scrub_shirt", POPLIN_SCRUBS),
    ("scrub_pants", POPLIN_SCRUBS),
    ("toigo_t_shirt", JERSEY_TEE),
    ("hospital_gown", GOWN),
    ("jeans", DENIM),
    ("cargo_pants", TWILL_TROUSERS),
)


def fabric_for(material_name: str) -> Fabric | None:
    for needle, fabric in FABRICS:
        if needle in material_name:
            return fabric
    return None


# ---------------------------------------------------------------- GLB accessors

_CT = {5126: ("f4", 4), 5125: ("u4", 4), 5123: ("u2", 2), 5121: ("u1", 1), 5122: ("i2", 2), 5120: ("i1", 1)}
_NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def read_accessor(doc: dict, binary: bytes, index: int) -> np.ndarray:
    acc = doc["accessors"][index]
    if "sparse" in acc:
        raise RuntimeError(f"accessor {index} is sparse; refusing")
    view = doc["bufferViews"][acc["bufferView"]]
    dtype, size = _CT[acc["componentType"]]
    comps = _NC[acc["type"]]
    stride = view.get("byteStride") or size * comps
    start = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    count = acc["count"]
    out = np.empty((count, comps), dtype=np.dtype("<" + dtype))
    raw = np.frombuffer(binary, dtype=np.uint8, count=stride * (count - 1) + size * comps, offset=start)
    rows = np.lib.stride_tricks.as_strided(raw, shape=(count, size * comps), strides=(stride, 1))
    out[:] = np.ascontiguousarray(rows).view("<" + dtype).reshape(count, comps)
    if acc.get("normalized") and dtype != "f4":
        out = out.astype(np.float64) / float(np.iinfo(np.dtype(dtype)).max)
    return out.astype(np.float64) if dtype == "f4" else out


# ---------------------------------------------------------------- colour

def srgb_to_linear(x: np.ndarray) -> np.ndarray:
    x = np.asarray(x, dtype=np.float64)
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(x: np.ndarray) -> np.ndarray:
    x = np.clip(np.asarray(x, dtype=np.float64), 0.0, 1.0)
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * x ** (1.0 / 2.4) - 0.055)


def luminance(rgb: np.ndarray) -> np.ndarray:
    return 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]


def image_bytes(doc: dict, binary: bytes, texture_index: int) -> bytes:
    image = doc["images"][doc["textures"][texture_index]["source"]]
    view = doc["bufferViews"][image["bufferView"]]
    start = view.get("byteOffset", 0)
    return binary[start:start + view["byteLength"]]


def decode_rgba(data: bytes) -> np.ndarray:
    from PIL import Image

    return np.asarray(Image.open(io.BytesIO(data)).convert("RGBA"), dtype=np.float64) / 255.0


# ---------------------------------------------------------------- fabric sources

@dataclass
class Tile:
    name: str
    size_mm: tuple[float, float]
    albedo_lum: list[np.ndarray]  # mip chain of linear luminance / mean, HxW
    normal: list[np.ndarray]  # mip chain, HxWx3 tangent (x right, y up, z out)
    rough: list[np.ndarray]  # mip chain, HxW 0..1
    ao: list[np.ndarray]  # mip chain, HxW 0..1
    px_per_mm: float
    record: dict


MIP_LEVELS = 6
UNIQUE_UV_OVERLAP = 0.2
BLENDER_CANDIDATES = (
    "/Applications/Blender.app/Contents/MacOS/Blender",
    str(Path.home() / "Applications/Blender-5.3.app/Contents/MacOS/Blender"),
)
UNWRAP_SCRIPT = Path(__file__).resolve().with_name("unwrap_garment_uv_blender.py")


def mip_chain(img: np.ndarray) -> list[np.ndarray]:
    chain = [img]
    for _ in range(MIP_LEVELS - 1):
        cur = chain[-1]
        h, w = (cur.shape[0] // 2) * 2, (cur.shape[1] // 2) * 2
        if h < 4 or w < 4:
            break
        cur = cur[:h, :w]
        chain.append(0.25 * (cur[0::2, 0::2] + cur[1::2, 0::2] + cur[0::2, 1::2] + cur[1::2, 1::2]))
    return chain


def sample_mip(chain: list[np.ndarray], col: np.ndarray, row: np.ndarray, lod: np.ndarray) -> np.ndarray:
    """Trilinear sample: lod is log2 of the tile pixels one atlas texel spans."""
    lod = np.clip(lod, 0.0, len(chain) - 1.0)
    base = np.floor(lod).astype(np.int64)
    frac = lod - base
    shape = (len(col),) + chain[0].shape[2:]
    out = np.zeros(shape)
    for level in np.unique(base):
        sel = base == level
        lo = sample_wrap(chain[level], col[sel] / 2.0**level, row[sel] / 2.0**level)
        upper = min(level + 1, len(chain) - 1)
        hi = sample_wrap(chain[upper], col[sel] / 2.0**upper, row[sel] / 2.0**upper)
        f = frac[sel] if lo.ndim == 1 else frac[sel][:, None]
        out[sel] = lo * (1 - f) + hi * f
    return out


def load_manifest() -> dict:
    return json.loads(MANIFEST.read_text(encoding="utf-8"))


def load_tile(cache: Path, source: str, target_px_per_mm: float, manifest: dict, magnify: float = 1.0) -> Tile:
    from PIL import Image

    entry = manifest["sources"].get(source)
    if entry is None:
        raise RuntimeError(f"STOP: fabric source {source} is not pinned in {MANIFEST.name}")
    maps: dict[str, np.ndarray] = {}
    for kind, spec in entry["maps"].items():
        path = cache / spec["file"]
        if not path.exists():
            raise RuntimeError(f"STOP: {path} missing (fetch {spec['url']})")
        data = path.read_bytes()
        if sha_bytes(data) != spec["sha256"]:
            raise RuntimeError(f"STOP: {path} sha256 differs from the pinned {spec['sha256']}")
        img = Image.open(io.BytesIO(data))
        img.load()
        width_mm, height_mm = entry["sizeMm"]
        # Magnified k times, the scan covers k times the surface, so it needs k times fewer
        # pixels per scan-millimetre to match the atlas density.
        native = img.size[0] / width_mm
        scale = min(1.0, target_px_per_mm * magnify / native)
        if scale < 1.0:
            size = (max(64, round(img.size[0] * scale)), max(64, round(img.size[1] * scale)))
            # 16-bit greyscale maps resize in I;16/F mode; colour maps in RGB.
            if img.mode in ("I;16", "I;16B", "I", "F"):
                img = Image.fromarray(np.asarray(img, dtype=np.float32)).resize(size, Image.Resampling.BOX)
            else:
                img = img.convert("RGB").resize(size, Image.Resampling.BOX)
        arr = np.asarray(img, dtype=np.float64)
        if arr.ndim == 2:
            peak = 65535.0 if arr.max() > 255.0 else 255.0
            arr = arr / peak
        else:
            peak = 65535.0 if arr.max() > 255.0 else 255.0
            arr = arr[..., :3] / peak
        maps[kind] = arr
    diff = srgb_to_linear(maps["diffuse"])
    lum = luminance(diff)
    lum = lum / float(lum.mean())
    normal = maps["normal"] * 2.0 - 1.0
    normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
    rough = maps["roughness"] if maps["roughness"].ndim == 2 else maps["roughness"][..., 0]
    ao = maps["ao"] if maps["ao"].ndim == 2 else maps["ao"][..., 0]
    width_mm, height_mm = entry["sizeMm"]
    return Tile(
        name=source,
        size_mm=(float(width_mm), float(height_mm)),
        albedo_lum=mip_chain(lum),
        normal=mip_chain(normal),
        rough=mip_chain(rough),
        ao=mip_chain(ao),
        px_per_mm=lum.shape[1] / float(width_mm) / magnify,
        record={"source": source, "url": entry["pageUrl"], "licence": entry["licence"],
                "magnify": magnify, "sampledPx": [int(lum.shape[1]), int(lum.shape[0])]},
    )


def sample_wrap(img: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Bilinear sample with wrap; x,y in pixel units (column,row)."""
    h, w = img.shape[:2]
    x = x - 0.5
    y = y - 0.5
    x0 = np.floor(x)
    y0 = np.floor(y)
    fx = x - x0
    fy = y - y0
    x0i = x0.astype(np.int64) % w
    y0i = y0.astype(np.int64) % h
    x1i = (x0i + 1) % w
    y1i = (y0i + 1) % h
    if img.ndim == 3:
        fx = fx[:, None]
        fy = fy[:, None]
    a = img[y0i, x0i]
    b = img[y0i, x1i]
    c = img[y1i, x0i]
    d = img[y1i, x1i]
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def _projection_frame(axis: int, sign: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Right-handed (column, up) world directions for a projection plane facing axis*sign.

    cross(column, up) equals the outward face normal, so a tile's tangent-space normal
    (x along columns, y up the image, z out) maps to world without mirroring.
    """
    s = sign[:, None]
    one = np.ones_like(s)
    if axis == 0:  # faces +-X: columns along -+Z, up +Y
        return np.array([0.0, 0.0, -1.0]) * s, np.array([0.0, 1.0, 0.0]) * one
    if axis == 1:  # faces +-Y: columns along +X, up -+Z
        return np.array([1.0, 0.0, 0.0]) * one, np.array([0.0, 0.0, -1.0]) * s
    return np.array([1.0, 0.0, 0.0]) * s, np.array([0.0, 1.0, 0.0]) * one  # faces +-Z


def triplanar(tile: Tile, p_mm: np.ndarray, n: np.ndarray, foot_mm: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Return (albedo luminance ratio, world-space weave tilt, rough, ao) at the scan's real size."""
    weights = np.abs(n) ** TRIPLANAR_SHARPNESS
    weights /= weights.sum(axis=1, keepdims=True)
    lum = np.zeros(len(p_mm))
    rough = np.zeros(len(p_mm))
    ao = np.zeros(len(p_mm))
    nrm = np.zeros((len(p_mm), 3))
    for axis in range(3):
        w = weights[:, axis]
        sign = np.where(n[:, axis] >= 0.0, 1.0, -1.0)
        col_world, up_world = _projection_frame(axis, sign)
        col = np.sum(p_mm * col_world, axis=1) * tile.px_per_mm
        row = -np.sum(p_mm * up_world, axis=1) * tile.px_per_mm
        # Mip by the texel's longest surface footprint: stretched atlas regions would otherwise
        # point-sample the weave along their long axis and streak.
        lod = np.log2(np.maximum(foot_mm * tile.px_per_mm, 1.0))
        lum += w * sample_mip(tile.albedo_lum, col, row, lod)
        rough += w * sample_mip(tile.rough, col, row, lod)
        ao += w * sample_mip(tile.ao, col, row, lod)
        t = sample_mip(tile.normal, col, row, lod)
        # Tangential detail only: the projection plane's own normal (t.z * face) differs from
        # the surface normal off-axis and would tilt every texel, not just the weave.
        nrm += w[:, None] * (t[:, 0:1] * col_world + t[:, 1:2] * up_world)
    return lum, nrm, rough, ao


# ---------------------------------------------------------------- seams

MIN_ISLAND_AREA_M2 = 0.008


def uv_islands(tris: np.ndarray, vertex_count: int) -> np.ndarray:
    """Island id per triangle: triangles sharing a raw (unwelded) vertex share an island."""
    parent = np.arange(vertex_count)

    def find(x: int) -> int:
        root = x
        while parent[root] != root:
            root = parent[root]
        while parent[x] != root:
            parent[x], x = root, parent[x]
        return root

    for a, b, c in tris:
        ra, rb, rc = find(a), find(b), find(c)
        parent[rb] = ra
        parent[find(rc)] = ra
    return np.array([find(a) for a in tris[:, 0]])


def edge_classes(positions: np.ndarray, tris: np.ndarray, uv: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Return (seam_edges, boundary_edges) as raw vertex index pairs.

    Positions are welded at 1e-5 m. A welded edge used by one triangle is a mesh boundary
    (hem, cuff, neckline, opening). A welded edge used by two triangles whose UVs differ at
    either endpoint is a UV cut, which on a sewn garment is a seam (vertices split only for
    shading normals are not). Edges touching a UV island
    smaller than MIN_ISLAND_AREA_M2 are dropped: small islands are atlas packing debris
    (the hm08 scrub shirt has hundreds), not sewn panels.
    """
    key = np.round(positions / 1e-5).astype(np.int64)
    _, weld = np.unique(key, axis=0, return_inverse=True)
    weld = weld.reshape(-1)
    island = uv_islands(tris, len(positions))
    area = 0.5 * np.linalg.norm(np.cross(positions[tris[:, 1]] - positions[tris[:, 0]], positions[tris[:, 2]] - positions[tris[:, 0]]), axis=1)
    island_area: dict[int, float] = {}
    for isl, a in zip(island.tolist(), area.tolist()):
        island_area[isl] = island_area.get(isl, 0.0) + a
    big = np.array([island_area[i] >= MIN_ISLAND_AREA_M2 for i in island.tolist()])
    raw_edges = np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]])
    edge_tri = np.tile(np.arange(len(tris)), 3)
    welded = np.sort(weld[raw_edges], axis=1)
    order = np.lexsort((welded[:, 1], welded[:, 0]))
    welded = welded[order]
    raw_edges = raw_edges[order]
    edge_tri = edge_tri[order]
    boundaries = []
    seams = []
    i = 0
    n = len(welded)
    while i < n:
        j = i + 1
        while j < n and welded[j, 0] == welded[i, 0] and welded[j, 1] == welded[i, 1]:
            j += 1
        if welded[i, 0] != welded[i, 1] and bool(big[edge_tri[i:j]].all()):
            if j - i == 1:
                boundaries.append(raw_edges[i])
            else:
                first = {int(weld[v]): uv[v] for v in raw_edges[i]}
                for k in range(i + 1, j):
                    other = {int(weld[v]): uv[v] for v in raw_edges[k]}
                    if any(np.abs(first[w] - other[w]).max() > 1e-4 for w in first if w in other):
                        seams.append(raw_edges[i])
                        break
        i = j
    as_array = lambda rows: np.array(rows, dtype=np.int64).reshape(-1, 2)  # noqa: E731
    return seam_chains(as_array(seams), weld, positions), as_array(boundaries)


MIN_SEAM_CHAIN_MM = 60.0
MAX_JUNCTION_FRACTION = 0.1


def seam_chains(edges: np.ndarray, weld: np.ndarray, positions: np.ndarray) -> np.ndarray:
    """Keep UV-cut edges that form sewn-seam polylines.

    A seam is a chain: its welded vertices have degree <= 2 apart from a few junctions. A
    component with many degree-3+ vertices is a lattice of atlas cuts (the hm08 scrub shirt
    carries one over its chest), and a component shorter than MIN_SEAM_CHAIN_MM is debris.
    """
    if len(edges) == 0:
        return edges
    w = weld[edges]
    nodes, inverse = np.unique(w.reshape(-1), return_inverse=True)
    local = inverse.reshape(-1, 2)
    parent = np.arange(len(nodes))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for a, b in local:
        parent[find(a)] = find(b)
    comp = np.array([find(i) for i in range(len(nodes))])
    degree = np.bincount(local.reshape(-1), minlength=len(nodes))
    length = np.linalg.norm(positions[edges[:, 0]] - positions[edges[:, 1]], axis=1) * 1000.0
    edge_comp = comp[local[:, 0]]
    keep = np.zeros(len(edges), dtype=bool)
    for c in np.unique(edge_comp):
        members = np.nonzero(comp == c)[0]
        junction = float((degree[members] >= 3).mean())
        total = float(length[edge_comp == c].sum())
        if total >= MIN_SEAM_CHAIN_MM and junction <= MAX_JUNCTION_FRACTION:
            keep[edge_comp == c] = True
    return edges[keep]


def edge_samples(positions_mm: np.ndarray, edges: np.ndarray, step_mm: float = 0.5) -> tuple[np.ndarray, np.ndarray]:
    """Points along edges every step_mm and their running arc length (for stitch dashes)."""
    if len(edges) == 0:
        return np.zeros((0, 3)), np.zeros(0)
    pts = []
    arc = []
    for a, b in edges:
        pa = positions_mm[a]
        pb = positions_mm[b]
        length = float(np.linalg.norm(pb - pa))
        count = max(2, int(math.ceil(length / step_mm)) + 1)
        t = np.linspace(0.0, 1.0, count)
        pts.append(pa[None, :] * (1 - t[:, None]) + pb[None, :] * t[:, None])
        # Arc length measured from the lexicographically smaller endpoint, so the dash phase
        # does not depend on edge winding.
        origin = min(tuple(pa), tuple(pb))
        arc.append(np.linalg.norm(pts[-1] - np.array(origin)[None, :], axis=1))
    return np.concatenate(pts), np.concatenate(arc)


def smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def blurred_gauss(x: np.ndarray, sigma: float, blur: np.ndarray) -> np.ndarray:
    """exp(-(x/sigma)^2) widened by the texel footprint, with its integral kept."""
    eff = np.sqrt(sigma * sigma + blur * blur)
    return (sigma / eff) * np.exp(-(x / eff) ** 2)


def stitch_rows(d: np.ndarray, arc: np.ndarray, rows: tuple[float, ...], s: Seams, blur: np.ndarray) -> np.ndarray:
    h = np.zeros_like(d)
    if not rows:
        return h
    phase = (arc / s.stitch_period_mm) % 1.0
    dash = smoothstep(0.0, 0.08, phase) * (1.0 - smoothstep(s.stitch_duty - 0.08, s.stitch_duty, phase))
    # Dashes shorter than the texel footprint average to the duty cycle.
    keep = np.clip(1.0 - blur / (0.5 * s.stitch_period_mm), 0.0, 1.0)
    dash = s.stitch_duty + (dash - s.stitch_duty) * keep
    for row in rows:
        h -= s.stitch_depth_mm * blurred_gauss(d - row, s.stitch_sigma_mm, blur) * dash
    return h


def seam_height(d: np.ndarray, arc: np.ndarray, s: Seams, blur: np.ndarray) -> np.ndarray:
    h = -s.seam_valley_mm * blurred_gauss(d, s.seam_valley_sigma_mm, blur)
    h += s.allowance_height_mm * smoothstep(0.8, 2.5, d) * (1.0 - smoothstep(s.allowance_mm - 1.5, s.allowance_mm, d))
    return h + stitch_rows(d, arc, s.seam_stitch_rows_mm, s, blur)


def hem_height(d: np.ndarray, arc: np.ndarray, s: Seams, blur: np.ndarray) -> np.ndarray:
    roll = np.sqrt(np.clip(1.0 - (np.clip(s.hem_roll_mm - d, 0.0, None) / s.hem_roll_mm) ** 2, 0.0, 1.0))
    h = s.hem_height_mm * roll * (1.0 - smoothstep(s.hem_width_mm - 1.5, s.hem_width_mm, d))
    h -= s.hem_height_mm * (1.0 - roll)
    return h + stitch_rows(d, arc, s.hem_stitch_rows_mm, s, blur)


def field_gradient(points_mm, tree, arcs, profile, s: Seams, radius_mm: float, foot_mm: np.ndarray):
    """Height, tangential gradient direction magnitude and valley weight from nearest edge."""
    count = len(points_mm)
    h = np.zeros(count)
    grad = np.zeros((count, 3))
    valley = np.zeros(count)
    if tree is None:
        return h, grad, valley
    dist, idx = tree.query(points_mm, k=1, distance_upper_bound=radius_mm)
    near = np.isfinite(dist)
    if not near.any():
        return h, grad, valley
    d = dist[near]
    arc = arcs[idx[near]]
    eps = 0.05
    blur = 0.5 * foot_mm[near]
    h0 = profile(d, arc, s, blur)
    h1 = profile(d + eps, arc, s, blur)
    slope = (h1 - h0) / eps
    away = points_mm[near] - tree.data[idx[near]]
    norm = np.linalg.norm(away, axis=1, keepdims=True)
    away = np.where(norm > 1e-9, away / np.maximum(norm, 1e-9), 0.0)
    h[near] = h0
    grad[near] = slope[:, None] * away
    valley[near] = blurred_gauss(d, max(s.seam_valley_sigma_mm, 1e-3), blur)
    return h, grad, valley


# ---------------------------------------------------------------- raster

@dataclass
class Raster:
    res: int
    index: np.ndarray  # flat texel index
    p: np.ndarray  # bind-pose position (m)
    n: np.ndarray  # interpolated unit normal
    t: np.ndarray  # unit tangent (+u)
    b: np.ndarray  # unit bitangent (glTF image up = -v)
    overlap: np.ndarray  # texel shared by surfaces far apart in mirror-folded space
    x0: float  # mirror plane
    foot_mm: np.ndarray  # longest surface extent of one atlas texel, mm
    g: np.ndarray  # interpolated geometric normal (area-weighted faces per raw vertex)


OVERLAP_SPREAD_M = 0.05


def rasterize(res: int, uv: np.ndarray, pos: np.ndarray, nrm: np.ndarray, tris: np.ndarray) -> Raster:
    """Texel centres covered by each triangle in the (wrapped) UV atlas.

    Where UV islands overlap, an outward-facing triangle owns the texel over an inward-facing
    one (outer shell over a garment's inner shell), then the front-most. MakeHuman garments share one UV region between mirrored
    left and right panels; the bake samples everything in the garment's mirror-folded space
    (x -> |x - x0|), so both panels read identical texels. A texel is flagged `overlap` only
    when its competing triangles sit more than OVERLAP_SPREAD_M apart in that folded space,
    which is an asymmetric overlap the bake cannot serve both ways.
    The tangent frame matches three.js getTangentFrame / glTF: T = dP/du, B = -dP/dv
    (glTF UV origin is the image's top-left), orthogonalised against the shading normal.
    """
    owner = np.full(res * res, -1, dtype=np.int64)
    owner_key = np.full(res * res, -np.inf)
    bary = np.zeros((res * res, 3), dtype=np.float32)
    centroid = pos[tris].mean(axis=1)
    x0, z0 = float(pos[:, 0].mean()), float(pos[:, 2].mean())
    folded = np.stack([np.abs(centroid[:, 0] - x0), centroid[:, 1], centroid[:, 2]], axis=1).astype(np.float32)
    face = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
    face /= np.maximum(np.linalg.norm(face, axis=1, keepdims=True), 1e-12)
    radial = np.stack([centroid[:, 0] - x0, np.zeros(len(tris)), centroid[:, 2] - z0], axis=1)
    radial /= np.maximum(np.linalg.norm(radial, axis=1, keepdims=True), 1e-12)
    # Outer shell beats inner shell; among outer triangles the front-most (max z) wins, so a
    # front/back UV overlap is owned coherently by the front panel rather than as a mosaic.
    outward = np.where(np.sum(face * radial, axis=1) >= 0.0, 10.0, 0.0) + centroid[:, 2]
    lo = np.full((res * res, 3), np.inf, dtype=np.float32)
    hi = np.full((res * res, 3), -np.inf, dtype=np.float32)
    frames = np.zeros((len(tris), 2, 3))
    for k, (i0, i1, i2) in enumerate(tris):
        uv0, uv1, uv2 = uv[i0] * res, uv[i1] * res, uv[i2] * res
        e1 = uv1 - uv0
        e2 = uv2 - uv0
        det = e1[0] * e2[1] - e1[1] * e2[0]
        if abs(det) < 1e-9:
            continue
        p0, p1, p2 = pos[i0], pos[i1], pos[i2]
        q1 = p1 - p0
        q2 = p2 - p0
        # dP/du and dP/dv in texel units.
        dpdu = (q1 * e2[1] - q2 * e1[1]) / det
        dpdv = (q2 * e1[0] - q1 * e2[0]) / det
        frames[k, 0] = dpdu
        frames[k, 1] = -dpdv
        bb_lo = np.floor(np.minimum(np.minimum(uv0, uv1), uv2)).astype(int)
        bb_hi = np.ceil(np.maximum(np.maximum(uv0, uv1), uv2)).astype(int)
        xs = np.arange(bb_lo[0], bb_hi[0] + 1) + 0.5
        ys = np.arange(bb_lo[1], bb_hi[1] + 1) + 0.5
        gx, gy = np.meshgrid(xs, ys)
        gx = gx.ravel()
        gy = gy.ravel()
        rx = gx - uv0[0]
        ry = gy - uv0[1]
        w1 = (rx * e2[1] - ry * e2[0]) / det
        w2 = (e1[0] * ry - e1[1] * rx) / det
        w0 = 1.0 - w1 - w2
        tol = -1e-6
        inside = (w0 >= tol) & (w1 >= tol) & (w2 >= tol)
        if not inside.any():
            continue
        tx = np.floor(gx[inside]).astype(np.int64) % res
        ty = np.floor(gy[inside]).astype(np.int64) % res
        flat = ty * res + tx
        lo[flat] = np.minimum(lo[flat], folded[k])
        hi[flat] = np.maximum(hi[flat], folded[k])
        win = outward[k] > owner_key[flat]
        flat = flat[win]
        owner[flat] = k
        owner_key[flat] = outward[k]
        bary[flat, 0] = w0[inside][win]
        bary[flat, 1] = w1[inside][win]
        bary[flat, 2] = w2[inside][win]
    covered = np.nonzero(owner >= 0)[0]
    tri = tris[owner[covered]]
    w = bary[covered].astype(np.float64)
    p = pos[tri[:, 0]] * w[:, 0:1] + pos[tri[:, 1]] * w[:, 1:2] + pos[tri[:, 2]] * w[:, 2:3]
    n = nrm[tri[:, 0]] * w[:, 0:1] + nrm[tri[:, 1]] * w[:, 1:2] + nrm[tri[:, 2]] * w[:, 2:3]
    # Triplanar weights follow the surface itself: shipped shading normals can disagree with
    # the geometry (the ED gown's skirt carries vertical normals on vertical panels), and a
    # projection chosen from them is edge-on to the surface and streaks.
    # Per raw vertex (not welded): a garment's inner shell and outer shell share positions with
    # opposite winding, and welding them would cancel their normals.
    area_n = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
    vg = np.zeros((len(pos), 3))
    for corner in range(3):
        np.add.at(vg, tris[:, corner], area_n)
    vg /= np.maximum(np.linalg.norm(vg, axis=1, keepdims=True), 1e-12)
    g = vg[tri[:, 0]] * w[:, 0:1] + vg[tri[:, 1]] * w[:, 1:2] + vg[tri[:, 2]] * w[:, 2:3]
    g_len = np.linalg.norm(g, axis=1, keepdims=True)
    # Where the surface has no direction (isolated degenerate faces, opposed shells that cancel)
    # the shading normal stands in.
    g = np.where(g_len > 1e-3, g / np.maximum(g_len, 1e-12), n)
    # Degenerate vertex normals (shipped garments carry a few zero-length ones) fall back to
    # the face normal.
    face = np.cross(pos[tri[:, 1]] - pos[tri[:, 0]], pos[tri[:, 2]] - pos[tri[:, 0]])
    face /= np.maximum(np.linalg.norm(face, axis=1, keepdims=True), 1e-12)
    length = np.linalg.norm(n, axis=1, keepdims=True)
    n = np.where(length > 1e-4, n / np.maximum(length, 1e-12), face)
    # A triangle degenerate in 3D (non-zero in UV) has neither; give it +Z.
    bad = np.linalg.norm(n, axis=1) < 0.5
    n[bad] = np.array([0.0, 0.0, 1.0])
    t = frames[owner[covered], 0]
    b = frames[owner[covered], 1]
    foot = np.maximum(np.linalg.norm(t, axis=1), np.linalg.norm(b, axis=1)) * 1000.0
    t = t - n * np.sum(t * n, axis=1, keepdims=True)
    t /= np.maximum(np.linalg.norm(t, axis=1, keepdims=True), 1e-12)
    handed = np.sign(np.sum(np.cross(n, t) * b, axis=1))
    handed[handed == 0] = 1.0
    b = np.cross(n, t) * handed[:, None]
    spread = np.max(hi[covered] - lo[covered], axis=1)
    # Fold every texel into the +x half (reflection is an isometry: encoded tangent-space
    # values are unchanged, and mirrored panels now sample the same weave and seam field).
    left = p[:, 0] < x0
    for vec in (n, t, b, g):
        vec[left, 0] = -vec[left, 0]
    p[left, 0] = 2 * x0 - p[left, 0]
    return Raster(res=res, index=covered, p=p, n=n, t=t, b=b, overlap=spread > OVERLAP_SPREAD_M, x0=x0, foot_mm=foot, g=g)


def dilate_fill(img: np.ndarray, covered: np.ndarray) -> np.ndarray:
    """Fill every uncovered texel from its nearest covered texel (padding for mips/seams)."""
    from scipy.ndimage import distance_transform_edt

    mask = ~covered
    if not mask.any():
        return img
    _, (iy, ix) = distance_transform_edt(mask, return_indices=True)
    return img[iy, ix]


def choose_resolution(uv: np.ndarray, pos: np.ndarray, tris: np.ndarray) -> tuple[int, float]:
    e1 = uv[tris[:, 1]] - uv[tris[:, 0]]
    e2 = uv[tris[:, 2]] - uv[tris[:, 0]]
    area_uv = 0.5 * np.abs(e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0])
    area_m = 0.5 * np.linalg.norm(np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]]), axis=1)
    ok = area_uv > 1e-12
    metres_per_uv = float(np.median(np.sqrt(area_m[ok] / area_uv[ok])))
    res = MIN_RES
    while res < MAX_RES and res / (metres_per_uv * 1000.0) < MIN_PX_PER_MM:
        res *= 2
    return res, metres_per_uv


def uv_overlap_fraction(uv: np.ndarray, pos: np.ndarray, nrm: np.ndarray, tris: np.ndarray) -> float:
    """Fraction of covered texels (512 px probe) whose competing triangles sit apart."""
    raster = rasterize(512, uv, pos, nrm, tris)
    return float(raster.overlap.mean()) if len(raster.index) else 1.0


def blender_bin() -> str:
    import os

    for candidate in (os.environ.get("OPENCLINXR_BLENDER", ""), *BLENDER_CANDIDATES):
        if candidate and Path(candidate).exists():
            return candidate
    raise RuntimeError("STOP: no Blender found (set OPENCLINXR_BLENDER)")


def unique_corner_uv(pos: np.ndarray, tris: np.ndarray) -> tuple[np.ndarray, str]:
    """Smart UV Project on the welded garment surface; returns (corner_uv (T,3,2), version)."""
    import subprocess
    import tempfile

    key = np.round(pos / 1e-5).astype(np.int64)
    _, first, weld = np.unique(key, axis=0, return_index=True, return_inverse=True)
    weld = weld.reshape(-1)
    welded_tris = weld[tris]
    keep = (welded_tris[:, 0] != welded_tris[:, 1]) & (welded_tris[:, 1] != welded_tris[:, 2]) & (welded_tris[:, 0] != welded_tris[:, 2])
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp) / "in.npz"
        dst = Path(tmp) / "out.npz"
        np.savez(src, positions=pos[first], triangles=welded_tris[keep])
        done = subprocess.run(
            [blender_bin(), "--background", "--factory-startup", "--python-exit-code", "1",
             "--python", str(UNWRAP_SCRIPT), "--", str(src), str(dst)],
            capture_output=True, text=True,
        )
        if done.returncode != 0 or not dst.exists():
            raise RuntimeError(f"STOP: Blender unwrap failed\n{done.stdout[-2000:]}\n{done.stderr[-2000:]}")
        out = np.load(dst)
        kept_uv = out["corner_uv"]
        version = str(out["blender_version"])
    corner = np.zeros((len(tris), 3, 2))
    corner[keep] = kept_uv
    # Triangles degenerate after welding have no area; give them their first kept neighbour's
    # corner (they rasterize nothing either way).
    return corner, version


PACK_MARGIN = 0.004
# Painted construction lines: a black top-hat of the shipped atlas luminance (after a 1 px
# gaussian that drops the smear's speckle) at this window keeps lines up to ~5 px wide (the
# MakeHuman scrub pocket outline is 3-4 px at 2048); the smear stays under LINE_FLOOR.
PAINTED_LINE_SIGMA = 1.0
PAINTED_LINE_WINDOW = 11
PAINTED_LINE_FLOOR = 0.04
PAINTED_LINE_FULL = 0.07
PAINTED_LINE_DEPTH_MM = 0.5


def painted_lines(lum: np.ndarray, res: int) -> np.ndarray:
    """Mask in [0, 1] of thin dark lines painted in an atlas, resampled to res x res."""
    from PIL import Image
    from scipy import ndimage

    smooth = ndimage.gaussian_filter(lum, PAINTED_LINE_SIGMA)
    tophat = ndimage.grey_closing(smooth, size=(PAINTED_LINE_WINDOW, PAINTED_LINE_WINDOW)) - smooth
    mask = smoothstep(PAINTED_LINE_FLOOR, PAINTED_LINE_FULL, tophat)
    return np.asarray(Image.fromarray(mask.astype(np.float32), mode="F").resize((res, res), Image.BILINEAR), dtype=np.float64)


def corner_islands(tris: np.ndarray, corner_uv: np.ndarray) -> np.ndarray:
    """Island id per triangle: triangles sharing a (vertex, uv) corner share an island."""
    corners = tris.reshape(-1)
    quant = np.round(corner_uv.reshape(-1, 2) * (1 << 20)).astype(np.int64)
    _, corner_id = np.unique(np.stack([corners, quant[:, 0], quant[:, 1]], axis=1), axis=0, return_inverse=True)
    corner_id = corner_id.reshape(-1, 3)
    parent = np.arange(int(corner_id.max()) + 1)

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    for a, b, c in corner_id:
        ra, rb, rc = find(a), find(b), find(c)
        parent[rb] = ra
        parent[find(rc)] = ra
    roots = np.array([find(a) for a in corner_id[:, 0]])
    return np.unique(roots, return_inverse=True)[1].reshape(-1)


def pack_islands(tris: np.ndarray, corner_uv: np.ndarray, margin: float = PACK_MARGIN) -> np.ndarray:
    """Deterministic shelf packing of UV islands into the unit square at the largest uniform scale.

    Islands keep their relative scale (one texel density); each is turned so its bounding box
    is wider than tall, then shelves are filled tallest first. The scale is the largest found
    by bisection at which every shelf fits.
    """
    island = corner_islands(tris, corner_uv)
    count = int(island.max()) + 1
    local = []
    for k in range(count):
        pts = corner_uv[island == k].reshape(-1, 2)
        lo = pts.min(axis=0)
        size = pts.max(axis=0) - lo
        rotate = size[1] > size[0]
        local.append((lo, size[::-1] if rotate else size, rotate))
    order = sorted(range(count), key=lambda k: (-local[k][1][1], -local[k][1][0], k))

    def place(scale: float) -> list[tuple[float, float]] | None:
        x = y = margin
        shelf = 0.0
        at: list[tuple[float, float]] = [(0.0, 0.0)] * count
        for k in order:
            w, h = local[k][1] * scale
            if x + w + margin > 1.0:
                x = margin
                y += shelf + margin
                shelf = 0.0
            if w + 2 * margin > 1.0 or y + h + margin > 1.0:
                return None
            at[k] = (x, y)
            x += w + margin
            shelf = max(shelf, h)
        return at

    lo_s, hi_s = 0.0, 1.0 / max(max(max(s) for _, s, _ in local), 1e-9)
    for _ in range(40):
        mid = 0.5 * (lo_s + hi_s)
        if place(mid) is not None:
            lo_s = mid
        else:
            hi_s = mid
    at = place(lo_s)
    assert at is not None
    out = np.empty_like(corner_uv)
    for k in range(count):
        lo, _, rotate = local[k]
        sel = island == k
        rel = corner_uv[sel] - lo
        if rotate:
            rel = np.stack([rel[..., 1], rel[..., 0]], axis=-1)
        out[sel] = rel * lo_s + np.array(at[k])
    return out


def split_by_corner_uv(tris: np.ndarray, corner_uv: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Split vertices so each (vertex, uv) pair is one row: (new_tris, source_row, uv)."""
    corners = tris.reshape(-1)
    quant = np.round(corner_uv.reshape(-1, 2) * (1 << 20)).astype(np.int64)
    key = np.stack([corners, quant[:, 0], quant[:, 1]], axis=1)
    _, first, inverse = np.unique(key, axis=0, return_index=True, return_inverse=True)
    inverse = inverse.reshape(-1)
    return inverse.reshape(-1, 3), corners[first], corner_uv.reshape(-1, 2)[first]


def read_rows(doc: dict, binary: bytes, index: int) -> np.ndarray:
    """Raw element bytes of a dense accessor, one row per element."""
    acc = doc["accessors"][index]
    if "sparse" in acc:
        raise RuntimeError(f"accessor {index} is sparse; refusing")
    view = doc["bufferViews"][acc["bufferView"]]
    _, size = _CT[acc["componentType"]]
    width = size * _NC[acc["type"]]
    stride = view.get("byteStride") or width
    start = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    count = acc["count"]
    raw = np.frombuffer(binary, dtype=np.uint8, count=stride * (count - 1) + width, offset=start)
    return np.ascontiguousarray(np.lib.stride_tricks.as_strided(raw, shape=(count, width), strides=(stride, 1)))


# ---------------------------------------------------------------- bake

def encode_jpeg(rgb01: np.ndarray) -> bytes:
    from PIL import Image

    pixels = np.clip(np.round(rgb01 * 255.0), 0, 255).astype(np.uint8)
    buf = io.BytesIO()
    Image.fromarray(pixels, mode="RGB").save(buf, format="JPEG", quality=JPEG_QUALITY, subsampling=0, optimize=True)
    return buf.getvalue()


@dataclass
class Bake:
    albedo: bytes | None
    normal: bytes
    orm: bytes
    record: dict


def bake_garment(
    fabric: Fabric,
    tile: Tile,
    macro: Tile,
    res: int,
    uv: np.ndarray,
    pos: np.ndarray,
    nrm: np.ndarray,
    tris: np.ndarray,
    case_linear: np.ndarray,
    seam_uv: np.ndarray | None = None,
    painted_lum: np.ndarray | None = None,
) -> Bake:
    from scipy.spatial import cKDTree

    raster = rasterize(res, uv, pos, nrm, tris)
    pos_mm = pos * 1000.0
    p_mm = raster.p * 1000.0
    lum_a, weave_a, rough_a, ao_a = triplanar(tile, p_mm, raster.g, raster.foot_mm)
    lum_b, weave_b, rough_b, ao_b = triplanar(macro, p_mm, raster.g, raster.foot_mm)
    lum = 1.0 + (lum_a - 1.0) + fabric.macro_albedo * (lum_b - 1.0)
    weave_n = weave_a + fabric.macro_normal * weave_b
    rough = 0.5 * (rough_a + rough_b)
    ao = ao_b

    # Sewing seams come from the garment's own UV cuts (seam_uv, default uv); a regenerated
    # layout's island borders are not seams. A garment that had no UVs passes zeros: hems only.
    seam_edges, hem_edges = edge_classes(pos, tris, uv if seam_uv is None else seam_uv)
    s = fabric.seams
    reach = max(s.allowance_mm, max(s.seam_stitch_rows_mm, default=0.0)) + 3.0
    hem_reach = s.hem_width_mm + 3.0
    folded_mm = pos_mm.copy()
    folded_mm[:, 0] = raster.x0 * 1000.0 + np.abs(folded_mm[:, 0] - raster.x0 * 1000.0)
    seam_pts, seam_arc = edge_samples(folded_mm, seam_edges)
    hem_pts, hem_arc = edge_samples(folded_mm, hem_edges)
    seam_tree = cKDTree(seam_pts) if len(seam_pts) else None
    hem_tree = cKDTree(hem_pts) if len(hem_pts) else None
    _, g_seam, v_seam = field_gradient(p_mm, seam_tree, seam_arc, seam_height, s, reach, raster.foot_mm)
    _, g_hem, v_hem = field_gradient(p_mm, hem_tree, hem_arc, hem_height, s, hem_reach, raster.foot_mm)
    # Front/back panels sharing UVs show the owner's seam field on both. Their side seams and
    # hems sit on the shared island border, so the fields agree there; `overlap` counts the
    # texels where they may not.
    grad = g_seam + g_hem
    grad -= raster.n * np.sum(grad * raster.n, axis=1, keepdims=True)

    # Weave detail around the shading normal, then the seam/hem height gradient.
    detail = weave_n - raster.n * np.sum(weave_n * raster.n, axis=1, keepdims=True)
    # Construction lines painted into the shipped atlas (pocket outlines, plackets, panel
    # seams) become stitched valleys: the atlas's own smear is discarded with its colour.
    painted = np.zeros(len(raster.index))
    if painted_lum is not None:
        line = painted_lines(painted_lum, res)
        rows, cols = np.divmod(raster.index, res)
        painted = line[rows, cols]
        d_row, d_col = np.gradient(-PAINTED_LINE_DEPTH_MM * line)
        step = np.maximum(raster.foot_mm, 1e-6)
        grad = grad + (d_col[rows, cols] / step)[:, None] * raster.t - (d_row[rows, cols] / step)[:, None] * raster.b
    world = raster.n + fabric.normal_strength * detail - grad
    world /= np.maximum(np.linalg.norm(world, axis=1, keepdims=True), 1e-12)
    ts = np.stack([np.sum(world * raster.t, axis=1), np.sum(world * raster.b, axis=1), np.sum(world * raster.n, axis=1)], axis=1)
    ts[:, 2] = np.maximum(ts[:, 2], 0.05)
    ts /= np.linalg.norm(ts, axis=1, keepdims=True)

    seam_ao = 1.0 - s.seam_ao * np.maximum(np.maximum(v_seam, v_hem * 0.5), painted)
    occlusion = (1.0 - fabric.ao_strength * (1.0 - np.clip(ao, 0.0, 1.0))) * seam_ao
    rough_mean = float(rough.mean())
    roughness = np.clip(fabric.roughness_mean + (rough - rough_mean) * fabric.roughness_contrast, 0.3, 1.0)

    covered = np.zeros(res * res, dtype=bool)
    covered[raster.index] = True
    covered = covered.reshape(res, res)

    def to_image(values: np.ndarray, fill: np.ndarray) -> np.ndarray:
        img = np.empty((res * res, values.shape[1]))
        img[:] = fill
        img[raster.index] = values
        return dilate_fill(img.reshape(res, res, values.shape[1]), covered)

    normal_img = to_image(ts * 0.5 + 0.5, np.array([0.5, 0.5, 1.0]))
    orm_img = to_image(np.stack([occlusion, roughness, np.zeros_like(roughness)], axis=1), np.array([1.0, fabric.roughness_mean, 0.0]))

    for label, values in (("normal", ts), ("occlusion", occlusion), ("roughness", roughness)):
        if not np.all(np.isfinite(values)):
            raise RuntimeError(f"STOP: non-finite {label} in the {fabric.kind} bake")
    record: dict = {
        "fabric": fabric.kind,
        "resolution": res,
        "coveredTexels": int(len(raster.index)),
        "overlappedTexels": int(raster.overlap.sum()),
        "seamEdges": int(len(seam_edges)),
        "hemEdges": int(len(hem_edges)),
        "tile": tile.record,
        "macroTile": macro.record,
        "roughnessMean": round(float(roughness.mean()), 4),
        "occlusionMean": round(float(occlusion.mean()), 4),
        "paintedLineTexels": int((painted > 0.5).sum()),
    }
    albedo = None
    if not fabric.keep_albedo:
        ratio = 1.0 + fabric.albedo_contrast * (lum - 1.0)
        ratio *= (1.0 - 0.5 * (1.0 - seam_ao))
        ratio /= float(ratio.mean())
        linear = np.clip(case_linear[None, :] * ratio[:, None], 0.0, 1.0)
        # Restore the exact case mean after clipping (white coats clip their brightest texels).
        mean = linear.mean(axis=0)
        gain = np.where(mean > 1e-6, case_linear / np.maximum(mean, 1e-6), 1.0)
        linear = np.clip(linear * gain[None, :], 0.0, 1.0)
        if not np.all(np.isfinite(linear)):
            raise RuntimeError(f"STOP: non-finite albedo in the {fabric.kind} bake")
        albedo_img = to_image(linear_to_srgb(linear), linear_to_srgb(case_linear))
        albedo = encode_jpeg(albedo_img)
        record["caseLinearRgb"] = [round(float(c), 5) for c in case_linear]
        record["bakedLinearMean"] = [round(float(c), 5) for c in linear.mean(axis=0)]
    return Bake(albedo=albedo, normal=encode_jpeg(normal_img), orm=encode_jpeg(orm_img), record=record)


# ---------------------------------------------------------------- GLB patch

def garment_primitives(doc: dict) -> dict[int, list[dict]]:
    out: dict[int, list[dict]] = {}
    for mesh in doc.get("meshes", []):
        for prim in mesh.get("primitives", []):
            mat = prim.get("material")
            if mat is not None:
                out.setdefault(mat, []).append(prim)
    return out


def case_colour(doc: dict, binary: bytes, material: dict, uv: np.ndarray, tris: np.ndarray) -> tuple[np.ndarray, str]:
    pbr = material.get("pbrMetallicRoughness", {})
    factor = np.array(pbr.get("baseColorFactor", [1.0, 1.0, 1.0, 1.0])[:3], dtype=np.float64)
    # The colour the shipped material renders: factor times the texture's covered-texel mean
    # (a near-white MakeHuman atlas darkens a blueprint factor by 10-30%).
    if "baseColorTexture" not in pbr:
        return factor, "baseColorFactor"
    rgba = decode_rgba(image_bytes(doc, binary, pbr["baseColorTexture"]["index"]))
    h, w = rgba.shape[:2]
    # Mean over texels at triangle centroids and vertices weighted by area is close enough to
    # the covered-texel mean; use the raster for exactness.
    pos = np.zeros((len(uv), 3))
    nrm = np.tile(np.array([0.0, 0.0, 1.0]), (len(uv), 1))
    raster = rasterize(w, uv, pos, nrm, tris) if w == h else None
    linear = srgb_to_linear(rgba[..., :3]).reshape(-1, 3)
    texels = linear[raster.index] if raster is not None and len(raster.index) else linear
    return texels.mean(axis=0) * factor, "baseColorFactor x baseColorTexture covered-texel linear mean"


def apply(doc: dict, binary: bytes, cache: Path, rebake: bool, only: set[str] | None) -> tuple[dict, bytes, list[dict]]:
    from PIL import __version__ as pil_version

    manifest = load_manifest()
    parts: list[bytes] = [binary]
    length = len(binary)

    def append(payload: bytes) -> int:
        nonlocal length
        pad = (-length) % 4
        if pad:
            parts.append(b"\x00" * pad)
            length += pad
        offset = length
        parts.append(payload)
        length += len(payload)
        doc.setdefault("bufferViews", []).append({"buffer": 0, "byteOffset": offset, "byteLength": len(payload)})
        return len(doc["bufferViews"]) - 1

    def add_texture(payload: bytes, name: str) -> int:
        view = append(payload)
        doc.setdefault("images", []).append({"name": name, "mimeType": "image/jpeg", "bufferView": view})
        doc.setdefault("samplers", []).append({"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071})
        doc.setdefault("textures", []).append({"source": len(doc["images"]) - 1, "sampler": len(doc["samplers"]) - 1})
        return len(doc["textures"]) - 1

    prims_by_material = garment_primitives(doc)
    records: list[dict] = []
    tiles: dict[tuple[str, float, float], Tile] = {}
    for index, material in enumerate(doc.get("materials", [])):
        name = str(material.get("name", ""))
        fabric = fabric_for(name)
        if fabric is None or (only and not any(o in name for o in only)):
            continue
        prims = prims_by_material.get(index, [])
        if not prims:
            continue
        if "normalTexture" in material and not rebake:
            raise RuntimeError(f"STOP: {name} already carries a normalTexture; pass --rebake to replace it")
        if len(prims) != 1:
            raise RuntimeError(f"STOP: {name} is drawn by {len(prims)} primitives; the bake expects one")
        prim = prims[0]
        attrs = prim["attributes"]
        pos = read_accessor(doc, binary, attrs["POSITION"])
        nrm = read_accessor(doc, binary, attrs["NORMAL"])
        tris = read_accessor(doc, binary, prim["indices"]).reshape(-1, 3).astype(np.int64)
        original_uv = read_accessor(doc, binary, attrs["TEXCOORD_0"]) if "TEXCOORD_0" in attrs else None
        overlap = uv_overlap_fraction(original_uv, pos, nrm, tris) if original_uv is not None else 1.0
        unwrap: dict | None = None
        if overlap > UNIQUE_UV_OVERLAP:
            corner_uv, blender_version = unique_corner_uv(pos, tris)
            corner_uv = pack_islands(tris, corner_uv)
            tris, source_row, uv = split_by_corner_uv(tris, corner_uv)
            vertex_count_before = len(pos)
            # A garment that has UVs keeps them in TEXCOORD_0 (cast_bind_check.py and the refit
            # match MakeClothes garments to their library file through that layout); the bake
            # layout goes to TEXCOORD_1 and the fabric maps name it with texCoord 1.
            bake_uv_attr = "TEXCOORD_0" if original_uv is None else "TEXCOORD_1"
            if original_uv is not None and "TEXCOORD_1" in attrs and not rebake:
                raise RuntimeError(f"STOP: {name} already carries TEXCOORD_1")
            for attr, accessor in list(attrs.items()):
                if attr == bake_uv_attr:
                    continue
                acc = doc["accessors"][accessor]
                rows = read_rows(doc, binary, accessor)[source_row]
                new_acc = {k: v for k, v in acc.items() if k not in ("bufferView", "byteOffset", "count", "min", "max", "sparse")}
                new_acc.update({"bufferView": append(rows.tobytes()), "count": int(len(source_row))})
                if attr == "POSITION":
                    values = pos[source_row]
                    new_acc["min"] = [float(x) for x in values.min(axis=0).astype(np.float32)]
                    new_acc["max"] = [float(x) for x in values.max(axis=0).astype(np.float32)]
                doc["accessors"].append(new_acc)
                attrs[attr] = len(doc["accessors"]) - 1
            for target in prim.get("targets", []):
                for attr, accessor in list(target.items()):
                    acc = doc["accessors"][accessor]
                    rows = read_rows(doc, binary, accessor)[source_row]
                    values = read_accessor(doc, binary, accessor)[source_row]
                    new_acc = {k: v for k, v in acc.items() if k not in ("bufferView", "byteOffset", "count", "min", "max", "sparse")}
                    new_acc.update({"bufferView": append(rows.tobytes()), "count": int(len(source_row))})
                    if attr == "POSITION":
                        new_acc["min"] = [float(x) for x in values.min(axis=0).astype(np.float32)]
                        new_acc["max"] = [float(x) for x in values.max(axis=0).astype(np.float32)]
                    doc["accessors"].append(new_acc)
                    target[attr] = len(doc["accessors"]) - 1
            uv_payload = uv.astype("<f4")
            doc["accessors"].append({
                "bufferView": append(uv_payload.tobytes()), "componentType": 5126, "count": int(len(uv)), "type": "VEC2",
            })
            attrs[bake_uv_attr] = len(doc["accessors"]) - 1
            wide = len(source_row) > 65535
            index_payload = tris.reshape(-1).astype("<u4" if wide else "<u2")
            doc["accessors"].append({
                "bufferView": append(index_payload.tobytes()), "componentType": 5125 if wide else 5123,
                "count": int(index_payload.size), "type": "SCALAR",
            })
            prim["indices"] = len(doc["accessors"]) - 1
            pos = pos[source_row]
            nrm = nrm[source_row]
            seam_uv = original_uv[source_row] if original_uv is not None else np.zeros_like(uv)
            unwrap = {
                "attribute": bake_uv_attr,
                "originalOverlapFraction": round(overlap, 4),
                "blender": blender_version,
                "verticesBefore": int(vertex_count_before),
                "verticesAfter": int(len(source_row)),
            }
        else:
            uv = original_uv
            seam_uv = original_uv
        res, metres_per_uv = choose_resolution(uv, pos, tris)
        px_per_mm = res / (metres_per_uv * 1000.0)
        for magnify in (1.0, fabric.macro_scale):
            key = (fabric.source, round(px_per_mm, 3), magnify)
            if key not in tiles:
                tiles[key] = load_tile(cache, fabric.source, px_per_mm, manifest, magnify)
        tile = tiles[(fabric.source, round(px_per_mm, 3), 1.0)]
        macro = tiles[(fabric.source, round(px_per_mm, 3), fabric.macro_scale)]
        # The case colour reads the shipped texture through the shipped UVs.
        colour, colour_source = case_colour(doc, binary, material, seam_uv if unwrap is not None else uv, tris)
        painted_lum = None
        if fabric.painted_lines and unwrap is None and "baseColorTexture" in material.get("pbrMetallicRoughness", {}):
            rgba = decode_rgba(image_bytes(doc, binary, material["pbrMetallicRoughness"]["baseColorTexture"]["index"]))
            painted_lum = luminance(rgba[..., :3])
        bake = bake_garment(fabric, tile, macro, res, uv, pos, nrm, tris, colour, seam_uv, painted_lum)
        stem = name.replace("mat_makeclothes_library_", "").replace(".", "_")
        before = json.loads(json.dumps(material))
        tex_coord = {"texCoord": 1} if unwrap is not None and unwrap["attribute"] == "TEXCOORD_1" else {}
        pbr = material.setdefault("pbrMetallicRoughness", {})
        added = []
        if bake.albedo is not None:
            tex = add_texture(bake.albedo, f"{IMAGE_PREFIX}{fabric.source}_albedo_{stem}")
            pbr["baseColorTexture"] = {"index": tex, **tex_coord}
            alpha = float(pbr.get("baseColorFactor", [1, 1, 1, 1])[3])
            if alpha < 1.0:
                pbr["baseColorFactor"] = [1.0, 1.0, 1.0, alpha]
            else:
                pbr.pop("baseColorFactor", None)
            added.append(tex)
        normal_tex = add_texture(bake.normal, f"{IMAGE_PREFIX}{fabric.source}_normal_{stem}")
        orm_tex = add_texture(bake.orm, f"{IMAGE_PREFIX}{fabric.source}_orm_{stem}")
        material["normalTexture"] = {"index": normal_tex, **tex_coord}
        material["occlusionTexture"] = {"index": orm_tex, **tex_coord}
        pbr["metallicRoughnessTexture"] = {"index": orm_tex, **tex_coord}
        pbr["roughnessFactor"] = 1.0
        pbr["metallicFactor"] = 0.0
        added += [normal_tex, orm_tex]
        records.append({
            "materialIndex": index,
            "materialName": name,
            "caseColourSource": colour_source,
            "uniqueUv": unwrap,
            "metresPerUv": round(metres_per_uv, 4),
            "pxPerMm": round(px_per_mm, 3),
            "texturesAdded": added,
            "materialBefore": before,
            "bake": bake.record,
            "pillow": pil_version,
        })
    new_binary = b"".join(parts)
    doc["buffers"][0]["byteLength"] = len(new_binary)
    return doc, new_binary, records


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--glb", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=None, help="default: in place")
    parser.add_argument("--provenance", type=Path, default=None, help="sidecar to re-pin (default: <stem>.provenance.json)")
    parser.add_argument("--no-provenance", action="store_true")
    parser.add_argument("--cache", type=Path, default=DEFAULT_CACHE)
    parser.add_argument("--rebake", action="store_true")
    parser.add_argument("--only", action="append", default=None, help="material-name substring filter")
    parser.add_argument("--report", type=Path, default=None)
    args = parser.parse_args()

    output = args.output or args.glb
    source_raw = args.glb.read_bytes()
    input_sha = sha_bytes(source_raw)
    provenance_path = None if args.no_provenance else (args.provenance or args.glb.with_name(args.glb.name.removesuffix(".glb") + ".provenance.json"))
    provenance = None
    if provenance_path is not None:
        provenance_text = provenance_path.read_text(encoding="utf-8")
        provenance = json.loads(provenance_text)
        if provenance.get("outputSha256") != input_sha or provenance.get("outputBytes") != len(source_raw):
            raise RuntimeError("STOP: sidecar does not pin the input GLB; refusing")
    doc, binary = parse_glb(source_raw)
    doc, new_binary, records = apply(doc, binary, args.cache, args.rebake, set(args.only) if args.only else None)
    if not records:
        raise RuntimeError("STOP: no garment material matched FABRICS")
    out_raw = encode_glb(doc, new_binary)
    out_sha = sha_bytes(out_raw)
    summary = [
        {"materialName": r["materialName"], "texturesAdded": r["texturesAdded"], "fabric": r["bake"]["fabric"],
         "resolution": r["bake"]["resolution"], "source": r["bake"]["tile"]["source"]}
        for r in records
    ]
    if provenance is not None:
        recorded_before = {k: provenance[k] for k in ("outputSha256", "outputBytes", "byteLineage") if k in provenance}
        provenance["outputSha256"] = out_sha
        provenance["outputBytes"] = len(out_raw)
        provenance["byteLineage"] = {
            "preImageFile": str(args.glb),
            "preImageSha256": input_sha,
            "derivationArgv": ["mise", "exec", "--", "python3", TOOL, *sys.argv[1:]],
            "recordedBefore": recorded_before,
            "stageRecord": {"stage": STAGE, "fabricMaterials": summary},
        }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(out_raw)
    if provenance is not None and provenance_path is not None:
        # The previous byteLineage goes back as its original text, so a diff shows only the new level.
        first = provenance_text.split("\n", 2)[1]
        text = json.dumps(provenance, indent=len(first) - len(first.lstrip()) or 2, ensure_ascii=False) + "\n"
        provenance_path.write_text(nest_verbatim(text, provenance_text, provenance), encoding="utf-8")
    report = {"stage": STAGE, "tool": TOOL, "inputSha256": input_sha, "outputSha256": out_sha,
              "inputBytes": len(source_raw), "outputBytes": len(out_raw), "materials": records}
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, indent=1) + "\n", encoding="utf-8")
    print(json.dumps({"stage": STAGE, "glb": str(output), "outputSha256": out_sha,
                      "bytesAdded": len(out_raw) - len(source_raw), "materials": summary}, indent=1))


if __name__ == "__main__":
    main()
