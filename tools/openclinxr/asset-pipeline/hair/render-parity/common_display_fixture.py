#!/usr/bin/env python3
"""A25 S1 regression fixture for common_display.py (the A24 Non-Color bypass).

Build phase (Blender):
  Blender -b --factory-startup --python common_display_fixture.py -- \
    --build --out DIR
Creates, from ONE top-origin linear array quantised to half precision:
  - fixture.halfbin          (identical values, halfbin entry point)
  - fixture.exr              (identical values, Blender-written EXR32)
  - emission-reference.png   (independent managed render: per-patch
                              Emission quads under AgX, same settings)
  - jobs.json                (halfbin + exr jobs for common_display.py)
Then run common_display.py on jobs.json, then measure phase (plain python):
  python3 common_display_fixture.py --measure --out DIR
Gates: halfbin vs EXR <= 2/65535 per channel on interiors; both vs the
emission reference <= 1/255 on interiors; linear 0.18 does NOT emerge as
display 0.18; high-radiance patches retain distinct AgX roll-off;
orientation / channel ordering correct. Exit nonzero on any gate failure.
"""
import json, sys
from pathlib import Path

VALUES = [0.0, 0.001, 0.01, 0.03, 0.18, 0.5, 1.0, 2.0, 4.0, 16.0]
BLOCK = 64
COLS = len(VALUES)      # 10
ROWS = 6
NURSE = (0.2874408377269175, 0.1946178304415758, 0.1119324278369056)
ROBERT = (0.25415209433082675, 0.21223075741405523, 0.17464740365558504)
DARK = (0.024158, 0.010330, 0.005182)
ROW4 = [(2, 0.1, 0.01), (0.01, 2, 0.1), (0.1, 0.01, 2), (4, 0.5, 0.05),
        (0.5, 4, 0.05), (0.5, 0.05, 4), (16, 1, 0.1), (1, 16, 0.1),
        (0.18, 0.5, 2), (2, 0.18, 0.5)]
ROW5 = [NURSE, ROBERT, DARK,
        tuple(4 * v for v in NURSE), tuple(4 * v for v in ROBERT), tuple(4 * v for v in DARK),
        (1, 1, 1), (0.18, 0.18, 0.18), NURSE, (0.5, 0.25, 0.125)]


def build_array():
    import numpy as np
    a = np.zeros((ROWS * BLOCK, COLS * BLOCK, 4), dtype=np.float64)
    for c, v in enumerate(VALUES):
        for r, rgb in enumerate([(v, v, v), (v, 0, 0), (0, v, 0), (0, 0, v),
                                 ROW4[c], ROW5[c]]):
            a[r * BLOCK:(r + 1) * BLOCK, c * BLOCK:(c + 1) * BLOCK, :3] = rgb
    a[:, :, 3] = 1.0
    # Identical half-representable values through both entry points.
    return a.astype("<f2").astype(np.float32)


def build(out: Path):
    import bpy
    import numpy as np
    out.mkdir(parents=True, exist_ok=True)
    a = build_array()
    h, w = a.shape[0], a.shape[1]
    a.astype("<f2").tofile(out / "fixture.halfbin")
    sc = bpy.context.scene
    vs = sc.view_settings
    vs.view_transform = "AgX"; vs.look = "None"; vs.exposure = 0.0; vs.gamma = 1.0
    sc.display_settings.display_device = "sRGB"

    # Blender-written EXR carrying the identical linear values.
    img = bpy.data.images.new("A25_FIXTURE_LIN", w, h, alpha=True, float_buffer=True)
    img.colorspace_settings.name = "Linear Rec.709"
    img.pixels.foreach_set(np.flipud(a).ravel().tolist())
    img.update()
    sc.render.image_settings.file_format = "OPEN_EXR"
    sc.render.image_settings.color_mode = "RGBA"
    sc.render.image_settings.color_depth = "32"
    img.save_render(str(out / "fixture.exr"), scene=sc)
    bpy.data.images.remove(img)

    # Independent managed reference: emission quads (colour normalised,
    # HDR carried by Strength) rendered through ordinary AgX.
    bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete(use_global=False)
    world = bpy.data.worlds.new("FIX_WORLD"); sc.world = world; world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (0, 0, 0, 1); bg.inputs["Strength"].default_value = 0.0
    bw = COLS * 0.64; bh = ROWS * 0.64
    for r in range(ROWS):
        for c in range(COLS):
            rgb = a[r * BLOCK + 8, c * BLOCK + 8, :3]
            mx = float(max(rgb.max(), 1e-12))
            m = bpy.data.materials.new(f"FIX_{r}_{c}"); m.use_nodes = True
            nt = m.node_tree; nt.nodes.clear()
            o = nt.nodes.new("ShaderNodeOutputMaterial")
            e = nt.nodes.new("ShaderNodeEmission")
            e.inputs["Color"].default_value = (float(rgb[0] / mx), float(rgb[1] / mx), float(rgb[2] / mx), 1.0)
            e.inputs["Strength"].default_value = mx
            nt.links.new(e.outputs["Emission"], o.inputs["Surface"])
            bpy.ops.mesh.primitive_plane_add(
                size=0.64,
                location=(-bw / 2 + (c + 0.5) * 0.64, bh / 2 - (r + 0.5) * 0.64, 0.0))
            ob = bpy.context.active_object
            ob.data.materials.append(m)
    cd = bpy.data.cameras.new("FIX_CAM"); cd.type = "ORTHO"; cd.ortho_scale = bw
    cd.sensor_fit = "HORIZONTAL"; cd.clip_start = 0.1; cd.clip_end = 20.0
    co = bpy.data.objects.new("FIX_CAM", cd); sc.collection.objects.link(co)
    co.location = (0, 0, 5.0); co.rotation_euler = (0, 0, 0)
    sc.camera = co
    sc.render.engine = "CYCLES"; sc.cycles.device = "CPU"
    sc.cycles.samples = 32; sc.cycles.use_denoising = False; sc.cycles.use_adaptive_sampling = False
    sc.render.resolution_x = w; sc.render.resolution_y = h; sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGB"; sc.render.image_settings.color_depth = "16"
    bpy.ops.render.render()
    bpy.data.images["Render Result"].save_render(str(out / "emission-reference.png"))
    print("FIXTURE emission reference written", flush=True)

    jobs = [
        {"tag": "fixture-exr", "input": str(out / "fixture.exr"), "kind": "exr",
         "output": str(out / "fixture-exr.png")},
        {"tag": "fixture-halfbin", "input": str(out / "fixture.halfbin"), "kind": "halfbin",
         "width": w, "height": h, "output": str(out / "fixture-halfbin.png")},
    ]
    json.dump(jobs, open(out / "jobs.json", "w"), indent=1)
    meta = {"values": VALUES, "rows": ROWS, "cols": COLS, "block": BLOCK,
            "width": w, "height": h,
            "row4": ROW4, "row5": ROW5}
    json.dump(meta, open(out / "fixture-meta.json", "w"), indent=1)
    print(f"FIXTURE_BUILD_DONE -> {out}", flush=True)


def _load_png16_rgb(path):
    import cv2
    img = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
    assert img is not None, path
    assert img.dtype == np_uint16(), (path, img.dtype)
    return img[:, :, [2, 1, 0]].astype("float64")  # cv2 BGR -> RGB


def np_uint16():
    import numpy as np
    return np.uint16


def measure(out: Path):
    import numpy as np
    hb = _load_png16_rgb(out / "fixture-halfbin.png")
    ex = _load_png16_rgb(out / "fixture-exr.png")
    em = _load_png16_rgb(out / "emission-reference.png")
    m = 10  # interior shrink
    def interior(img, r, c):
        blk = img[r * BLOCK + m:(r + 1) * BLOCK - m, c * BLOCK + m:(c + 1) * BLOCK - m]
        return np.median(blk.reshape(-1, 3), axis=0)
    max_hb_ex = 0.0
    max_vs_em = 0.0
    blocks = {}
    for r in range(ROWS):
        for c in range(COLS):
            a_, b_, e_ = interior(hb, r, c), interior(ex, r, c), interior(em, r, c)
            d1 = float(np.abs(a_ - b_).max()); d2 = float(np.abs(a_ - e_).max())
            max_hb_ex = max(max_hb_ex, d1); max_vs_em = max(max_vs_em, d2)
            blocks[f"r{r}c{c}"] = {"halfbin": a_.tolist(), "exr": b_.tolist(),
                                   "emission": e_.tolist(),
                                   "halfbinVsExrMaxCodes": d1, "halfbinVsEmissionMaxCodes": d2}
    gray = {v: float(interior(hb, 0, c)[0]) for c, v in enumerate(VALUES)}
    res = {
        "maxHalfbinVsExrCodes16": max_hb_ex,
        "maxHalfbinVsEmissionCodes16": max_vs_em,
        "grayRampHalfbinCodes16": gray,
        "gray018Display255": gray[0.18] / 257.0,
        "gray018RawLinearWouldBe255": 0.18 * 255.0,
        "highGrayDistinct": {str(v): gray[v] for v in (1.0, 2.0, 4.0, 16.0)},
        "blocks": blocks,
    }
    gates = {
        "halfbinVsExr_le2codes": max_hb_ex <= 2,
        "vsEmission_le257codes(1/255)": max_vs_em <= 257,
        "linear018_not_display018": abs(gray[0.18] / 257.0 - 45.9) > 5,
        "highDistinctIncreasing": gray[1.0] < gray[2.0] < gray[4.0] < gray[16.0] < 65535,
        "orientationTopLeftBlack": float(interior(hb, 0, 0).max()) <= 257,
        "channelOrderRow4Col0_RgtGgtB": bool(interior(hb, 4, 0)[0] > interior(hb, 4, 0)[1] > interior(hb, 4, 0)[2]),
        # AgX desaturates extreme (16,0,0); gate on the moderate patch.
        "channelOrderRow1_Ronly": bool(interior(hb, 1, 5)[0] > 1000
                                       and interior(hb, 1, 5)[2] <= 257
                                       and interior(hb, 1, 5)[1] < 0.25 * interior(hb, 1, 5)[0]),
    }
    res["gates"] = gates
    json.dump(res, open(out / "fixture-measure.json", "w"), indent=1)
    print(json.dumps({k: res[k] for k in
                      ("maxHalfbinVsExrCodes16", "maxHalfbinVsEmissionCodes16",
                       "gray018Display255", "gates")}, indent=1))
    if not all(gates.values()):
        print("FIXTURE_GATES_FAILED", flush=True)
        sys.exit(1)
    print("FIXTURE_GATES_PASS", flush=True)


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    if "--build" in argv:
        out = Path(argv[argv.index("--out") + 1])
        build(out)
    elif "--measure" in argv:
        out = Path(argv[argv.index("--out") + 1])
        measure(out)
    else:
        raise SystemExit("usage: --build|--measure --out DIR")


if __name__ == "__main__":
    main()
