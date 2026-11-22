"""Asset paths (repo-relative, CC0 provider cache) and colour tables the Blender render layer reads."""
from __future__ import annotations

KEY_AZ, KEY_EL = 35.0, 30.0

SENSOR = 36.0

LENS = 85.0

EYES_REL = ".openclinxr-local/provider-cache/eyes/makehuman-default/low-poly.mhclo"

# CC0 Mindfront mesh eyelashes (licence ledger row makehuman-eyelashes01); no texture, coloured here.
LASHES_REL = ".openclinxr-local/provider-cache/facial/sources/makehuman-eyelashes01/extracted/eyelashes"

LASH_RGB = {"dark_brown": (0.030, 0.020, 0.014), "black": (0.012, 0.010, 0.010), "brown": (0.060, 0.038, 0.024)}

# CC0 MakeHuman system assets (2020 CC0 release, header in each .mhclo): without them the parted
# lips show the unlit head interior as an RGB 0 slit.
TEETH_REL = ".openclinxr-local/provider-cache/facial/teeth_base/teeth_base.mhclo"

TONGUE_REL = ".openclinxr-local/provider-cache/facial/tongue01/tongue01.mhclo"

SHIRT_REL = (".openclinxr-local/provider-cache/garments/sources/makehuman-shirts01/"
             "toigo_basic_tucked_t-shirt/toigo_basic_tucked_t-shirt.mhclo")

# CC0 MakeHuman "Hair editor" pack (Tomas Klecer): geometry-node curve fur per body region on the hm08 UV.
FUR_REL = ".openclinxr-local/provider-cache/haireditor/hair/haireditor/fur.blend"

FUR_RGB = {"brown": ((0.117, 0.094, 0.047), (0.031, 0.016, 0.004)),
           "dark_brown": ((0.060, 0.040, 0.022), (0.016, 0.009, 0.003)),
           "black": ((0.020, 0.016, 0.013), (0.006, 0.005, 0.004)),
           "blonde": ((0.40, 0.30, 0.16), (0.16, 0.10, 0.04)),
           "grey": ((0.35, 0.33, 0.31), (0.10, 0.09, 0.08))}

PANTS_REL = (".openclinxr-local/provider-cache/garments/sources/makehuman-pants01/"
             "cortu_cargo_pants/cargo_pants.mhclo")

# Linear RGB (major, minor) for the MPFB EnhancedEye iris; the default material is blue.
IRIS = {"brown": ((0.20, 0.09, 0.035), (0.07, 0.032, 0.014)), "dark_brown": ((0.09, 0.04, 0.015), (0.035, 0.016, 0.007)),
        "hazel": ((0.25, 0.16, 0.06), (0.09, 0.08, 0.03)), "green": ((0.12, 0.20, 0.08), (0.05, 0.08, 0.03))}
