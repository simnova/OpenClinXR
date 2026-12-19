# Hairbox v1

Hairbox is OpenClinXR's deterministic CPU strand-groom generator. It turns a text-and-avatar
request into `hair.cxrhair`, `manifest.json`, and a contact-sheet preview. This vendored copy
contains the import closure needed by `hairbox.py`, `evaluate.py`, `regress.py`, and their tests;
it deliberately excludes prompt, Blender, TRELLIS, shell-wrapper, and cache files.

## Provenance and licence

- Upstream source: `/Volumes/files/openclinxr-assets/store/strand-hair-2026-12-13/hair`, vendored
  from the cumulative `hair-harvest-2026-12-15/hw2e` working copy (hw2b–hw2d ponytail changes;
  hw2e diagnosed a runtime occlusion issue and did not change the groom generator).
- Code licence: MIT, copyright 2026 Simnova / OpenCloudXR Contributors; see [LICENSE](LICENSE).
- The corpus combines a CC0 MakeHuman fixture and MIT meshoptimizer fixtures. Exact credits and
  source revisions are in [corpus/NOTICE.md](corpus/NOTICE.md).

## Generate a groom

Run from the repository root:

```sh
mise exec -- python3 tools/openclinxr/asset-pipeline/hair/hairbox/hairbox.py \
  tools/openclinxr/asset-pipeline/hair/hairbox/requests/pony-d2.json \
  --out /tmp/openclinxr-hairbox-pony-d2 --no-learn
```

Learning is off by default. `--no-learn` remains accepted so recorded commands state the safe
mode explicitly. Only `--learn` permits updates to `playbook.json`, `priors.json`, and
`runs.jsonl`; set `HAIRBOX_STATE` to a writable directory outside the source tree when using it.
Relative avatar paths in the shipped requests are resolved from the repository root when the
command is run there.

The request fields with the largest visible effect are:

- `avatar`: tracked repo GLB used to derive the skull, head-local frame, and attachment transform.
- `description`: selects style, length, texture, part, colour, and (for `pony-d2`) the low tie.
- `lods`: strand counts, switch distances, gravity, and physics policy.
- Bob/shoulder styles: `volume`, `hairline_mul`, `part_half`, `guides`, `points`, and `frizz`.
- Sleek low ponytail: the bob fields plus `clump`, `cover_full`, `cover_extra`,
  `cover_grid_density`, `rim_hug`, `rim_join`, `side_hug`, `sleek_hug`, and `sleek_rel`.

## Gathered styles via generate.py (generate-9, cost/edge pass generate-10)

`generate.py` also accepts ponytail and bun requests in the same
version/avatar/description/seed/color format, e.g.
`"long straight light brown hair pulled back into a mid-height ponytail"` or
`"long straight light brown hair in a low bun"` (tie heights high/mid/low from
the playbook tie lexicon; a bare ponytail/bun uses the `hair_groom` style
default tie). Texture defaults to straight and length to long when unstated.
The sleek gathered parameters, the sideburn/temple root rows in
`hair_groom.feature_roots`, and the tie-touch validator
(`generate.validate_gathered`, recorded in the manifest) are documented in
`generate.py`. The format has no hair-tie object: the bundle every guide
passes through at the tie covers the gather point. Generate-10 keeps the
groom under 2,000 guides / 2 MB / 4 minutes (the generate-9 defaults were
7,500 guides and ~19 minutes, dominated by the finisher's per-point lift)
and adds nape extension roots, jittered rim rows with edge wisps, a pressed
rounded bun coil, a back-hugging tapered tail, and a front tint clamp.

## Tracked requests

The runtime index and historical manifests identify these long-hair grooms:

| Request | Historical manifest | Repo avatar | Status |
| --- | --- | --- | --- |
| `nurse-v7.json` | `groom/v7/manifest.json` | `mpfb-clinical-nurse-adult.glb` | shipped |
| `parent-aisha-parent4.json` | `groom/parent4/manifest.json` | `mpfb-peds-parent-aisha.glb` | shipped |
| `ob-aisha-ob2.json` | `groom/ob2/manifest.json` | `mpfb-ob-patient-aisha.glb` | shipped |
| `pony-d2.json` | `hw2d/groom/pony-d2/manifest.json` | `mpfb-clinical-nurse-adult.glb` | pending |

The `v7` and `pony-d2` historical grooms were fitted to a store-only `nurse.glb`, not the later
tracked clinical-nurse GLB. The old/new GLBs are 17,356,336/17,387,564 bytes, SHA-256
`1b6b60628377712b532b84705d94b7e9967a539ea556e11ff004578be6a26863` /
`315466a4ae7468b19ac712811ee70062686389237d3ebddf89b2f2f1f15d9076`, with 15,896,207
differing byte positions (including the 31,228-byte length difference). Therefore the repo-local
`pony-d2` request is deterministic but cannot reproduce the historical groom byte-for-byte; the
tracked actor is intentionally the only dependency.

## Ship into UI-XR

The generator output is the input directory for the adjacent finishing tool:

```sh
mise exec -- python3 \
  tools/openclinxr/asset-pipeline/hair/strand-hair/ship_strand_hair.py \
  /tmp/openclinxr-hairbox-pony-d2 \
  apps/ui-xr/public/generated-humanoids/mpfb-clinical-nurse-adult.glb \
  '#8a6342'
```

`ship_strand_hair.py` smooths and lifts the guides against the actor head, writes the actor's
`.cxrhair` beside its GLB, and updates `strand-hair.json` for the runtime loader.

## Tests

The existing strand-hair Python test is a directly executable `unittest` file rather than a
package/turbo task, so the vendored tests follow the same direct-run convention. The fast suite
is designed to stay below 60 seconds total:

```sh
mise exec -- python3 tools/openclinxr/asset-pipeline/hair/hairbox/test_meshopt.py
mise exec -- python3 tools/openclinxr/asset-pipeline/hair/hairbox/test_hairbox.py --fast
mise exec -- python3 tools/openclinxr/asset-pipeline/hair/hairbox/test_hw2c.py
```

`test_hairbox.py` without `--fast` (simulation/render/envelope/end-to-end checks) and `regress.py` are slow
corpus/end-to-end tests. `test_hw2c.py --fast` is available when only its synthetic metric checks
are wanted, and
`test_hair_sim.py` is the slow six-simulated-second motion mirror. The hw2c
historical-reference assertions are also optional because the old groom bytes are not vendored;
set `HW2C_V7` and `HW2C_PONY_L2` to enable them.
