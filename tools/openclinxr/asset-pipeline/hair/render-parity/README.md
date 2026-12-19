# Hair render-parity tools

Canonical build and Cycles comparison (kept from the experiment rounds):
`build_canonical.py` builds the canonical strand bin from a frozen clinic
session; `validate_canonical.mts` checks a bin in the lab; `cycles_reference.py`
renders the Cycles reference (Blender); `reference-cache.py` keys/validates
cached reference entries (stale records are refused); `common_display.py` +
`common_display_fixture.py` pin the shared display conversion;
`fibre_material.py` mirrors the fibre-material resolver.

Capture (shipped groom, shipped default shading unless a mode says otherwise):

- Studio: `capture.sh studio nurse head_front,profile_p,profile_m,head_rear,crown <outDir>`
  (env `CAPTURE_CAMJSON=<cameras.json>`, `CAPTURE_HDRI_SRC=<studio_small_09_2k.hdr>`
  from Poly Haven, CC0; default mode `legacy`).
- Clinic: `capture.sh clinic nurse front,profile_p,rear <outDir> [distanceM]`
  (env `LANDMARKS_JSON=<points.json>`; cameras are generated at the distance,
  or read from `CLINIC_CAMJSON` when that file already exists).

`studio-capture.mts` is the lab driver (legacy/advanced/app modes, guides and
scene-linear exports). `clinic-capture.mts` is the live-app driver (freeze
export/injection, beauty PNGs, `landmarks-app-*.json`). `capture.sh` wraps
both through heavy-slot and stages/removes temporary HDRI/canonical copies.

Measurement: `make-sheets.py` lays labelled native crops into one PNG;
`compare-images.py A B` reports pixel difference and silhouette overlap, and
`compare-images.py --landmarks CANON CAMERAS LMAPP VIEW` checks projected
landmarks against the canonical bin (fails above 1 px RMS).

Tests (script runners, no pytest): `test_build_canonical.py`,
`test_common_display.py`, `test_fibre_material.py`, `test_reference_cache.py`,
`test_capture.py` (fail-closed capture/driver/cache guards). Run any with
`mise exec -- python3 <file>` from the repo root.

The finished experiment rounds (a26–a34 scripts) are not here any more; they
live in git history and under tag `archive/hair-transport-research-2026-12-19`.
