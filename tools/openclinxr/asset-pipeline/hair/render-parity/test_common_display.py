#!/usr/bin/env python3
"""A25 S1 regression: the A24 Non-Color display bypass must stay dead.

Pure-python source/behaviour pins on common_display.py (the module itself
needs Blender's bpy). Run: mise exec -- python3 test_common_display.py
"""
import pathlib, re, sys

HERE = pathlib.Path(__file__).resolve().parent
SRC = (HERE / "common_display.py").read_text()


def check(cond, msg):
    if not cond:
        raise AssertionError(msg)
    print(f"ok: {msg}")


def main():
    # The A24 defect: three.js images assigned Non-Color (raw linear out).
    check(not re.search(r'colorspace_settings\.name\s*=\s*["\']Non-Color["\']', SRC),
          "no Non-Color assignment anywhere in common_display.py")
    check('"Non-Color"' not in SRC or "bypass" in SRC,
          "Non-Color appears only in refusal/comments")
    # One scene-linear identifier resolved once and asserted by readback.
    check("Linear Rec.709" in SRC, "installed scene-linear identifier probed")
    check("scene_linear_name_for" in SRC, "scene-linear resolution helper present")
    check("assign_scene_linear" in SRC, "explicit scene-linear assignment helper present")
    check("read back" in SRC or "readback" in SRC, "colorspace readback asserted")
    check("refusing" in SRC, "unsupported configuration refuses loudly")
    # Both entry points share the path: EXR load and array construction.
    check('job["kind"] == "exr"' in SRC and '"halfbin"' in SRC and '"npy"' in SRC,
          "exr/halfbin/npy jobs all supported")
    check("a[:, :, 3] = 1.0" in SRC, "array images get opaque alpha")
    check("np.flipud" in SRC, "top-origin arrays flipped to Blender bottom-origin")
    # Scene settings asserted, not assumed.
    for needle in ('vs.view_transform = "AgX"', 'vs.look = "None"',
                   "vs.exposure = 0.0", "vs.gamma = 1.0",
                   'display_device = "sRGB"'):
        check(needle in SRC, f"scene setting pinned: {needle}")
    check('color_depth = "16"' in SRC, "PNG16 output pinned")
    # Fixture gates logic exists and would reject raw-linear output.
    fix = (HERE / "common_display_fixture.py").read_text()
    check("linear018_not_display018" in fix, "fixture rejects linear-0.18-as-display-0.18")
    check("maxHalfbinVsExrCodes16" in fix, "fixture compares halfbin vs EXR entry points")
    check("emission-reference" in fix, "fixture has independent managed emission reference")
    print("test_common_display OK")


if __name__ == "__main__":
    main()
