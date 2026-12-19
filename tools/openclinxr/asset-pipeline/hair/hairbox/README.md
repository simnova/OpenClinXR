# Hairbox v1

Hairbox is OpenClinXR's deterministic CPU strand-groom generator. It turns a text-and-avatar
request into `hair.cxrhair`, `manifest.json`, and a contact-sheet preview. This vendored copy
contains the import closure needed by `hairbox.py`, `generate.py` (including the Blender
`gathered_nodes.py` path for ponytails and buns), `evaluate.py`, `regress.py`, and their tests;
it deliberately excludes prompt, TRELLIS, shell-wrapper, and cache files.

## Provenance and licence

- Upstream source: `/Volumes/files/openclinxr-assets/store/strand-hair-2026-12-13/hair`, vendored
  from the cumulative `hair-harvest-2026-12-15/hw2e` working copy (hw2b–hw2d ponytail changes;
  hw2e diagnosed a runtime occlusion issue and did not change the groom generator).
- Code licence: MIT, copyright 2026 Simnova / OpenCloudXR Contributors; see [LICENSE](LICENSE).
- The corpus combines a CC0 MakeHuman fixture and MIT meshoptimizer fixtures. Exact credits and
  source revisions are in [corpus/NOTICE.md](corpus/NOTICE.md).

## Use as a station

The repeatable factory station is `hair_generate`
(`packages/openclinxr/factory-stations/src/hair_generate/`): one style menu
(`menu.ts`, the only place listing the 13 styles), plan-time refusals for an
unknown style, a missing GLB or an unsupported rig, and install beside the
actor GLB. One command builds a groom (add `--plan` for the dry run):

```sh
pnpm exec tsx tools/openclinxr/asset-pipeline/hair/hair-station-cli.ts \
  --actor-id nurse_a \
  --glb apps/ui-xr/public/generated-humanoids/mpfb-clinical-nurse-adult.glb \
  --style-id straight-long-side-part --colour "dark brown" --seed 7 \
  --out /tmp/openclinxr-hair-station-nurse
```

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

## Gathered styles via generate.py (Blender path, generate-14)

`generate.py` also accepts ponytail and bun requests in the same
version/avatar/description/seed/color format, e.g.
`"long straight light brown hair pulled back into a mid-height ponytail"` or
`"long straight light brown hair in a low bun"` (tie heights high/mid/low from
the playbook tie lexicon; a bare ponytail/bun uses the `hair_groom` style
default tie). The selectable style names `low_ponytail` and `low_bun` may be
given as `request.style` instead (seed required; a description, if given,
must agree). Texture defaults to straight and length to long when unstated.
Gathered styles are grown only by the Blender `gathered_nodes.py` path
through `generate.py`; the python groom (`hair_groom.groom`, `hairbox.build`)
refuses them and its refusal names that path. The tie-touch validator
(`generate.validate_gathered`, recorded in the manifest) and the guide
budget are documented in `generate.py`. The format has no hair-tie object:
the bundle every guide passes through at the tie covers the gather point.
The groom stays under 2,000 guides / 2 MB / 4 minutes: 1,500 scalp+tail
paired guides (frozen points for retained guides) plus long hairline-band,
sideburn, nape-edge and extended-short edge guides running root-to-tie, with
ear/sideburn/nape-low guides dropped and scalp-tint bins following the
lowest roots. Points between root and tie carry free parameter `w == 0`
(pinned to the scalp section in the renderer).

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

A `hairbox.py` groom directory is the input directory for the adjacent finishing tool
(`generate.py` and station outputs are already finished by the generator itself):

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
