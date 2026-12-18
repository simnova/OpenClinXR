#!/usr/bin/env python3
"""A32 tests: three->Cycles light conversion record, scalp bounds-rule
classifier, and clinic cache-key sensitivity (blocker/light/camera changes
must invalidate). Pure python (no bpy): conversion functions are extracted
from cycles_reference.py by AST so the module import (bpy) is not needed."""
import ast, copy, importlib.util, math
from pathlib import Path
import numpy as np

HERE = Path(__file__).parent


def load_ref_helpers():
    tree = ast.parse((HERE / "cycles_reference.py").read_text())
    keep = [n for n in tree.body if isinstance(n, ast.FunctionDef)
            and n.name in ("clinic_light_conversion_record", "three_to_blender")]
    assert len(keep) == 2
    mod = ast.Module(body=keep, type_ignores=[])
    ns = {"math": math}
    exec(compile(mod, "cycles_reference.py", "exec"), ns)
    return ns


def test_conversion_point_energy_is_4pi_candela():
    conv = load_ref_helpers()["clinic_light_conversion_record"]
    rec = conv([{"type": "PointLight", "name": "p", "intensity": 2.0, "color": [1, 1, 1],
                 "distance": 0, "decay": 2}])
    e = rec["lights"][0]["cycles"]["energy"]
    assert abs(e - 4 * math.pi * 2.0) < 1e-12
    assert rec["unsupported"] == []


def test_conversion_directional_and_hemi():
    conv = load_ref_helpers()["clinic_light_conversion_record"]
    rec = conv([
        {"type": "DirectionalLight", "name": "d", "intensity": 1.7, "color": [1, 0.8, 0.6]},
        {"type": "HemisphereLight", "name": "h", "intensity": 2.5, "color": [0.9, 0.9, 0.9],
         "groundColor": [0.2, 0.2, 0.2]}])
    assert rec["lights"][0]["cycles"] == {"kind": "SUN", "energy": 1.7}
    sky = rec["lights"][1]["cycles"]["skyRadiance"]
    assert abs(sky[0] - 0.9 * 2.5 / math.pi) < 1e-12


def test_conversion_records_unsupported_decay_and_distance():
    conv = load_ref_helpers()["clinic_light_conversion_record"]
    rec = conv([{"type": "PointLight", "name": "p", "intensity": 1.0, "color": [1, 1, 1],
                 "distance": 5.0, "decay": 1.0}])
    assert len(rec["unsupported"]) == 2


def sphere(radius_scale=(0.09, 0.12, 0.10), centre=(0.0, 0.95, 0.0), nlat=24, nlon=32):
    verts = []
    for i in range(nlat + 1):
        phi = math.pi * i / nlat
        for j in range(nlon):
            th = 2 * math.pi * j / nlon
            verts.append((centre[0] + radius_scale[0] * math.sin(phi) * math.cos(th),
                          centre[1] + radius_scale[1] * math.cos(phi),
                          centre[2] + radius_scale[2] * math.sin(phi) * math.sin(th)))
    tris = []
    for i in range(nlat):
        for j in range(nlon):
            a = i * nlon + j; b = i * nlon + (j + 1) % nlon
            c = (i + 1) * nlon + j; d = (i + 1) * nlon + (j + 1) % nlon
            tris.append((a, c, b)); tris.append((b, c, d))
    return np.array(verts), np.array(tris)


def load_scalp():
    spec = importlib.util.spec_from_file_location("a32_scalp", HERE / "a32-scalp-region.py")
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    return m


def test_scalp_rule_crown_included_face_band_excluded():
    scalp = load_scalp()
    # body-like bounds: add a torso column so height fractions match a standing body
    verts, tris = sphere()
    torso = []
    base = len(verts)
    for y in (0.0, 0.8):
        for x, z in ((-0.08, -0.05), (0.08, -0.05), (0.08, 0.05), (-0.08, 0.05)):
            torso.append((x, y, z))
    verts = np.vstack([verts, torso])
    tris = np.vstack([tris, [(base + 0, base + 1, base + 2), (base + 0, base + 2, base + 3),
                             (base + 4, base + 6, base + 5), (base + 4, base + 7, base + 6)]])
    mask, diag = scalp.classify_rest_faces(verts, tris, 0.65)
    cents = verts[tris].mean(axis=1)
    # crown faces (top of sphere) are candidates
    crown = cents[:, 1] > centre_top(verts) - 0.02
    assert mask[crown].any()
    # no candidate is a front face inside the nose/mouth band
    front_band = (cents[:, 2] >= diag["faceFrontD"]) & (cents[:, 1] < diag["crownMinH"]) & \
                 (cents[:, 1] >= diag["faceBandLo"]) & (cents[:, 1] <= diag["faceBandHi"])
    assert not mask[front_band].any()
    assert diag["heightAxis"] == "y"


def centre_top(verts):
    return float(verts[:, 1].max())


def test_scalp_density_monotonic():
    scalp = load_scalp()
    verts, tris = sphere()
    counts = []
    for d in (0.55, 0.65, 0.75):
        mm, _ = scalp.classify_rest_faces(verts, tris, d)
        counts.append(int(mm.sum()))
    assert counts[0] <= counts[1] <= counts[2]


def load_cache():
    spec = importlib.util.spec_from_file_location("reference_cache", HERE / "reference-cache.py")
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    return m


def synthetic_record(rc):
    cman = {"hairMaterial": {"fibreMaterialHash": "mh", "absorptionCoefficient": [0.1, 0.2, 0.3],
                             "roughness": 0.3, "radialRoughness": 0.3, "ior": 1.55,
                             "aspectRatio": 0.85, "offsetRad": 0.03, "fibreMaterialRecord": {}},
            "cameras": {"rear34": {"threePosition": [0, 1, 2], "threeTarget": [0, 1, 0], "vfovDeg": 32,
                                   "resolution": [5120, 4000], "blenderMatrixWorld": [[1, 0, 0, 0]] * 4}},
            "canonicalSha256": "canon", "canonicalBytes": 1, "childCount": 40000,
            "transportMode": "full", "clinicLightConversion": {"lights": []},
            "clinicSpec": {"sha256": "spec"}, "hdriSha256": None,
            "opaqueIdentity": {"totalKeptTriangles": 10, "meshes": [{"posedSha256": "a"}]},
            "hideBody": True, "hiddenBindBody": ["body"], "border": True,
            "borderRects": {"rear34": {"rectTopOriginPx": [0, 0, 10, 10]}},
            "blenderVersion": "5.2.2", "device": "cpu",
            "samples": 48, "seeds": [0], "denoiser": "off", "adaptiveSampling": False, "coverageScale": 0.25}
    eman = {"guidesSha1": "g1", "groom": {"strandMatrixWorld": [1] * 16, "capsulesPacked": [0.0], "bodyProjection": 0},
            "lights": {"effective": [{"type": "PointLight", "name": "p", "intensity": 2.0,
                                      "worldPosition": [0, 1, 0]}]}}
    return rc.build_clinic_record(cman, eman, "robert", "rear34", "clinic-reference", "implsha")


def test_clinic_key_sensitivity():
    rc = load_cache()
    base = synthetic_record(rc)
    k0 = rc.cache_key(base)
    assert rc.cache_key(copy.deepcopy(base)) == k0
    for mutate in (
        lambda r: r["lighting"]["effectiveLights"].__setitem__(0, {**r["lighting"]["effectiveLights"][0], "intensity": 3.0}),
        lambda r: r["opaqueGeometry"]["meshes"].__setitem__(0, {"posedSha256": "CHANGED"}),
        lambda r: r["camera"].__setitem__("threePosition", [9, 9, 9]),
        lambda r: r["pose"].__setitem__("guidesSha1", "other"),
        lambda r: r["implementation"].__setitem__("cyclesReferencePySha256", "v2"),
    ):
        r = copy.deepcopy(base); mutate(r)
        assert rc.cache_key(r) != k0


if __name__ == "__main__":
    import inspect, sys, tempfile
    failed = 0
    for name, fn in sorted((n, f) for n, f in globals().items() if n.startswith("test_") and callable(f)):
        try:
            if "tmp_path" in inspect.signature(fn).parameters:
                with tempfile.TemporaryDirectory() as d:
                    fn(Path(d))
            else:
                fn()
            print(f"PASS {name}")
        except Exception as e:
            failed += 1
            print(f"FAIL {name}: {type(e).__name__}: {e}")
    sys.exit(1 if failed else 0)
