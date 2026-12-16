"""Cast garments ship with fabric maps, and the fabric stage keeps its conventions.

Run: mise exec -- python3 tools/openclinxr/asset-pipeline/makeclothes/garment_fabric_maps_test.py
"""
from __future__ import annotations

import io
import sys
import unittest
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import apply_garment_fabric_maps as F  # noqa: E402
from apply_actor_hair_colour import parse_glb  # noqa: E402

REPO = HERE.parents[3]
HUMANOIDS = REPO / "apps/ui-xr/public/generated-humanoids"

# Materials on cast bodies that are not cloth garments: body parts, hidden-skin carriers,
# hair and footwear (leather, rubber and canvas shoes are out of the fabric stage's scope).
NOT_GARMENT = ("eyes", "eyebrow", "eyelash", "teeth", "tongue", "footwear", "hair")


CANDIDATES = REPO / "apps/ui-xr/public/xr-assets/humanoids/candidates"
CAST_CONSTANTS = REPO / "packages/openclinxr/asset-registry/src/cast-asset-constants-mod.ts"


def cast_glbs() -> list[Path]:
    # Every MPFB body actor-casting can stage. The motion-bind variant (the peds parent the
    # runtime draws) is a library-cast GLB under candidates/.
    import re

    names = sorted(set(re.findall(r'"(mpfb-[a-z0-9.-]+\.glb)"', CAST_CONSTANTS.read_text(encoding="utf-8"))))
    return [(CANDIDATES if ".motion-bind." in name else HUMANOIDS) / name for name in names]


def garment_materials(doc: dict) -> list[tuple[str, dict]]:
    used = {p.get("material") for m in doc.get("meshes", []) for p in m.get("primitives", [])}
    out = []
    for index, material in enumerate(doc.get("materials", [])):
        name = str(material.get("name", ""))
        if index not in used:
            continue
        if not (name.startswith("mat_makeclothes_library_") or name.startswith("openclinxr_real_garment_")):
            continue
        if any(token in name for token in NOT_GARMENT):
            continue
        out.append((name, material))
    return out


class ShippedCastGarments(unittest.TestCase):
    def test_every_cast_glb_is_present(self) -> None:
        missing = [str(p.relative_to(REPO)) for p in cast_glbs() if not p.exists()]
        self.assertEqual(missing, [])

    def test_every_cast_garment_matches_a_fabric(self) -> None:
        # Counterweight for the map check below: a garment no fabric row matches would be
        # skipped by the stage and still be a flat colour.
        unmatched = []
        for glb in cast_glbs():
            doc, _ = parse_glb(glb.read_bytes())
            for name, _material in garment_materials(doc):
                if F.fabric_for(name) is None:
                    unmatched.append(f"{glb.name}: {name}")
        self.assertEqual(unmatched, [])

    def test_every_cast_garment_ships_base_colour_and_normal_maps(self) -> None:
        bare = []
        seen = 0
        for glb in cast_glbs():
            doc, _ = parse_glb(glb.read_bytes())
            for name, material in garment_materials(doc):
                seen += 1
                pbr = material.get("pbrMetallicRoughness", {})
                lacks = [key for key, present in (
                    ("baseColorTexture", "baseColorTexture" in pbr),
                    ("normalTexture", "normalTexture" in material),
                ) if not present]
                if lacks:
                    bare.append(f"{glb.name}: {name} lacks {', '.join(lacks)}")
        self.assertGreaterEqual(seen, 21, "the eleven cast bodies carry 21 garment materials (2026-12-16)")
        self.assertEqual(bare, [])


class TangentFrame(unittest.TestCase):
    """The baked normal map follows glTF: +x along +u, +y up the image (toward -v)."""

    def quad(self, flip_u: bool = False):
        pos = np.array([[0, 0, 0], [0.1, 0, 0], [0.1, 0.1, 0], [0, 0.1, 0]], dtype=np.float64)
        # glTF v runs down the image, so world +y (up) is decreasing v.
        uv = np.array([[0.1, 0.9], [0.9, 0.9], [0.9, 0.1], [0.1, 0.1]])
        if flip_u:
            uv[:, 0] = 1.0 - uv[:, 0]
        nrm = np.tile([0.0, 0.0, 1.0], (4, 1))
        tris = np.array([[0, 1, 2], [0, 2, 3]])
        return pos, uv, nrm, tris

    def test_frame_axes(self) -> None:
        pos, uv, nrm, tris = self.quad()
        raster = F.rasterize(64, uv, pos, nrm, tris)
        self.assertGreater(len(raster.index), 1000)
        # Columns right of centre are x > x0, which the mirror fold leaves untouched.
        unfolded = (raster.index % 64) > 34
        self.assertTrue(np.allclose(raster.t[unfolded].mean(axis=0), [1, 0, 0], atol=1e-6))
        self.assertTrue(np.allclose(raster.b[unfolded].mean(axis=0), [0, 1, 0], atol=1e-6))
        # Folded texels carry the reflected frame.
        folded = (raster.index % 64) < 30
        self.assertTrue(np.allclose(raster.t[folded].mean(axis=0), [-1, 0, 0], atol=1e-6))

    def test_mirrored_uv_flips_tangent(self) -> None:
        pos, uv, nrm, tris = self.quad(flip_u=True)
        raster = F.rasterize(64, uv, pos, nrm, tris)
        unfolded = (raster.index % 64) < 30  # u mirrored: low columns are x > x0
        self.assertTrue(np.allclose(raster.t[unfolded].mean(axis=0), [-1, 0, 0], atol=1e-6))

    def test_triplanar_frames_are_right_handed(self) -> None:
        for axis in range(3):
            for sign in (1.0, -1.0):
                col, up = F._projection_frame(axis, np.array([sign]))
                face = np.zeros(3)
                face[axis] = sign
                self.assertTrue(np.allclose(np.cross(col[0], up[0]), face), (axis, sign))


def synthetic_tile(seed_shift: int = 0) -> F.Tile:
    yy, xx = np.mgrid[0:128, 0:128].astype(np.float64)
    lum = 1.0 + 0.1 * np.sin(2 * np.pi * (xx + seed_shift) / 8.0)
    normal = np.dstack([0.1 * np.cos(2 * np.pi * xx / 8.0), np.zeros_like(xx), np.ones_like(xx)])
    normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
    return F.Tile(
        name="synthetic", size_mm=(32.0, 32.0),
        albedo_lum=F.mip_chain(lum), normal=F.mip_chain(normal),
        rough=F.mip_chain(np.full_like(xx, 0.6) + 0.05 * np.sin(yy)), ao=F.mip_chain(np.full_like(xx, 0.9)),
        px_per_mm=4.0, record={"source": "synthetic"},
    )


def cylinder(segments: int = 24, rings: int = 8):
    pos, uv = [], []
    for r in range(rings + 1):
        for s in range(segments + 1):
            a = 2 * np.pi * s / segments
            pos.append([0.15 * np.sin(a), 1.0 + 0.4 * r / rings, 0.15 * np.cos(a)])
            uv.append([0.05 + 0.9 * s / segments, 0.05 + 0.9 * r / rings])
    pos = np.array(pos)
    nrm = pos.copy()
    nrm[:, 1] = 0.0
    nrm /= np.linalg.norm(nrm, axis=1, keepdims=True)
    tris = []
    w = segments + 1
    for r in range(rings):
        for s in range(segments):
            a, b, c, d = r * w + s, r * w + s + 1, (r + 1) * w + s + 1, (r + 1) * w + s
            tris += [[a, d, b], [b, d, c]]
    return pos, np.array(uv), nrm, np.array(tris)


class Bake(unittest.TestCase):
    def bake(self) -> F.Bake:
        pos, uv, nrm, tris = cylinder()
        case = np.array([0.05, 0.48, 0.52])
        return F.bake_garment(F.POPLIN_SCRUBS, synthetic_tile(), synthetic_tile(3), 256, uv, pos, nrm, tris, case)

    def test_case_colour_is_the_albedo_mean(self) -> None:
        from PIL import Image

        out = self.bake()
        self.assertEqual(out.record["bakedLinearMean"], [0.05, 0.48, 0.52])
        self.assertIsNotNone(out.albedo)
        decoded = np.asarray(Image.open(io.BytesIO(out.albedo)).convert("RGB"), dtype=np.float64) / 255.0
        mean = F.srgb_to_linear(decoded[20:230, 20:230]).reshape(-1, 3).mean(axis=0)
        self.assertTrue(np.allclose(mean, [0.05, 0.48, 0.52], atol=0.02), mean)

    def test_bake_is_deterministic(self) -> None:
        first, second = self.bake(), self.bake()
        self.assertEqual(first.albedo, second.albedo)
        self.assertEqual(first.normal, second.normal)
        self.assertEqual(first.orm, second.orm)

    def test_double_shell_bakes_finite(self) -> None:
        # An inner shell on the outer shell's positions with reversed winding (the hm08 scrub
        # shirt): per-vertex geometric normals must not cancel into NaN.
        from PIL import Image

        pos, uv, nrm, tris = cylinder()
        pos2 = np.concatenate([pos, pos])
        nrm2 = np.concatenate([nrm, -nrm])
        uv2 = np.concatenate([uv, uv])
        tris2 = np.concatenate([tris, tris[:, ::-1] + len(pos)])
        out = F.bake_garment(F.POPLIN_SCRUBS, synthetic_tile(), synthetic_tile(3), 256, uv2, pos2, nrm2, tris2, np.array([0.05, 0.48, 0.52]))
        albedo = np.asarray(Image.open(io.BytesIO(out.albedo)).convert("RGB"), dtype=np.float64)
        self.assertGreater(albedo[20:230, 20:230].mean(), 40.0)

    def test_hems_tilt_the_normal(self) -> None:
        # The open cylinder's two rims are hems: their rows must leave the flat normal.
        from PIL import Image

        normal = np.asarray(Image.open(io.BytesIO(self.bake().normal)).convert("RGB"), dtype=np.float64) / 255.0
        tilt = np.abs(normal[..., :2] - 0.5).max(axis=-1)
        rim = tilt[14:22, 40:216].mean()
        middle = tilt[120:136, 40:216].mean()
        self.assertGreater(out_ratio := rim / max(middle, 1e-6), 1.5, out_ratio)


class UniqueUv(unittest.TestCase):
    """The split and packer behind garments whose shipped UVs overlap (lab coat, gowns)."""

    def islands(self):
        # Two cylinder halves as separate islands, the second laid over the first in UV:
        # exactly the overlap the unwrap exists to remove.
        pos, uv, nrm, tris = cylinder()
        corner = uv[tris].copy()
        back = pos[tris][:, :, 2].mean(axis=1) < 0
        corner[back] = corner[back] * 0.5 + 0.1
        return pos, tris, corner

    def test_split_keeps_every_corner_position(self) -> None:
        pos, tris, corner = self.islands()
        new_tris, source, new_uv = F.split_by_corner_uv(tris, corner)
        self.assertTrue(np.array_equal(source[new_tris], tris))
        self.assertTrue(np.allclose(new_uv[new_tris], corner))
        self.assertGreater(len(source), len(np.unique(tris)))

    def test_pack_separates_islands_at_one_scale(self) -> None:
        pos, tris, corner = self.islands()
        packed = F.pack_islands(tris, corner)
        self.assertGreaterEqual(packed.min(), 0.0)
        self.assertLessEqual(packed.max(), 1.0)
        island = F.corner_islands(tris, corner)
        count = int(island.max()) + 1
        # Back half, and the front half cut by the cylinder's own UV seam.
        self.assertEqual(count, 3)
        boxes = [(packed[island == k].reshape(-1, 2).min(0), packed[island == k].reshape(-1, 2).max(0)) for k in range(count)]
        for a in range(count):
            for b in range(a + 1, count):
                (lo0, hi0), (lo1, hi1) = boxes[a], boxes[b]
                self.assertTrue(np.any(hi0 < lo1) or np.any(hi1 < lo0), (a, b, boxes))

        def area(c: np.ndarray) -> np.ndarray:
            e1, e2 = c[:, 1] - c[:, 0], c[:, 2] - c[:, 0]
            return 0.5 * np.abs(e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0])
        ratio = area(packed) / np.maximum(area(corner), 1e-12)
        self.assertTrue(np.allclose(ratio, ratio[0], rtol=1e-6))
        self.assertTrue(np.array_equal(packed, F.pack_islands(tris, corner)))


if __name__ == "__main__":
    unittest.main()
