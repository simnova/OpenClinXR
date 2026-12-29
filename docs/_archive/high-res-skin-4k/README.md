# High-resolution (4K) skin tier archive

Archive branch `archive/high-res-skin-4k`, created 2026-12-29 from `origin/main` at `03f917c1d`.
It preserves the 4K skin approach that landed in #807 and #810, including the parts that were only
on the M4 Mac. Nothing here changes runtime behaviour: `skin-high/index.json` is unchanged, and the
archived pipeline sits under `docs/_archive/`, outside the build and test globs.

Every statement below was checked on the M4 on 2026-12-29 unless it is marked **unknown**.

## What the 4K tier is

The shipped humanoid GLBs embed 2048x2048 skin maps. The high tier adds a second, 4096x4096 set per
character under `apps/ui-xr/public/generated-humanoids/skin-high/<stem>/`:

| File | Format | Content |
|------|--------|---------|
| `albedo.webp` | WebP, quality 95 | base colour |
| `normal.png` | lossless PNG, RGB | tangent-space normal, renormalised to unit length |
| `roughness.png` | lossless PNG, grayscale | roughness after the matte finish |
| `manifest.json` | JSON, schema `openclinxr.skin-high.v1` | resolution, texture names, material tuning, licence, source label, byte size and SHA-256 of each texture |

The packer is `tools/openclinxr/asset-pipeline/skin/case-skin/build_high_tier.py` (on main). It reads
`albedo.png`, `normal.png` and `roughness.png` from a source directory, resizes with LANCZOS only if a
map is not already 4096 square, applies the matte roughness finish, renormalises the normal map,
and writes the pack and manifest.

The texture binaries of the four shipped packs are gitignored. Git tracks only their manifests and
their entries in `tools/openclinxr/asset-store/runtime-assets.json`. All 12 shipped texture blobs are
published on GitHub as `refs/openclinxr-assets/<gitBlob>` (checked with `git ls-remote`), so they are
retrievable from GitHub, not only from the local asset store.

## Characters and packs

| Stem | Character | Pack status | Source label in manifest | Matte / min roughness | Pack bytes (albedo + normal + roughness) |
|------|-----------|-------------|--------------------------|-----------------------|------------------------------------------|
| `mpfb-clinical-physician-adult` | clinical physician | shipped, in index | `m4-minimax-skin-station-resident-r5-4k-cc0-pore-relief-matte` | 0.28 / 0.54 | 930,506 + 14,495,567 + 2,903,352 |
| `mpfb-family-partner-adult` | Anna Hayes, family partner | shipped, in index | `cc0-case-skin-albedo-plus-m4-4k-pore-normal-matte` | 0.28 / 0.54 | 916,500 + 14,136,599 + 2,287,534 |
| `mpfb-peds-nurse-kevin` | Kevin, peds nurse | shipped, in index | `m4-minimax-skin-station-4k-cc0-pore-relief` | 0.18 / 0.44 | 1,191,388 + 14,639,121 + 3,094,103 |
| `mpfb-peds-parent-aisha` | Aisha, peds parent | shipped, in index | `m4-minimax-skin-station-parent-t25-4k-cc0-pore-relief` | 0.18 / 0.44 | 981,662 + 14,456,508 + 2,843,961 |
| `mpfb-gown-ed-robert-hayes` | Robert Hayes, ED gown patient | **on this branch only, not in index** | `m4-minimax-skin-station-robert-a39-4k-cc0-pore-relief` | 0.18 / 0.44 | 1,298,180 + 14,330,628 + 3,122,279 |

All maps are 4096x4096 (checked with `sips`). Every manifest records licence `CC0-1.0`.

Robert's pack was uncommitted in the M4 worktree `/Volumes/files/src/ocl-skin-high-more`. It is
added here at its runtime path (its normal map through the asset store, see below), but it is deliberately **not** listed in
`apps/ui-xr/public/generated-humanoids/skin-high/index.json`, so the runtime never requests it.

## How the runtime chooses the tier

`packages/openclinxr/xr-asset-loading-lib/skin-high/src/skin-high-tier.ts`, called from
`packages/openclinxr/xr-asset-loading/src/generated-loaders.ts`:

1. URL parameter `skinTier=standard|quest|2k` forces the embedded 2048 maps; `skinTier=high|4k` forces 4K.
2. Otherwise a user agent containing `OculusBrowser` (native Quest) gets `standard`.
3. Otherwise (OpenCloudXR server-rendered streaming and desktop browsers) the tier is `high`.

On `high`, the loader fetches `skin-high/index.json` once. Only stems listed there get a manifest
fetch and a texture swap; the humanoid first renders with its embedded 2048 maps and is upgraded in
place. Any failure silently keeps the 2048 maps.

## Where the 4K maps came from

The 4K source maps are outputs of the MiniMax H3 skin station
(`tools/openclinxr/asset-pipeline/skin/minimax-h3`, November 2026). That directory is no longer on
main; it survives in git history, for example in `f784bfd3b`. The station replayed recorded chains of
$0 steps with `python3 -m optimise.redit_chain`, and `data/replays.json` lists the chains with the
output directory each one must reproduce.

Byte-for-byte SHA-256 comparison of the Dec 27 staging copies in
`ocl-skin-high-more/.openclinxr-local/skin-high-staging/` against the station store
(`minimax-skin-station/.openclinxr-local/minimax-skin-store/minimax-skin-cases/`):

| Staging copy | Identical to station output | Chain recipe |
|--------------|-----------------------------|--------------|
| `robert` | `reference_cast/robert_reference/run2/redit/chainbuild-a39/23-uv_pad` | `redit/chain-a39.json` |
| `physician` | `ward_delirium_med_rec_v1/senior_resident_ward_v1/run1/chainbuild-r5/19-uv_pad` | `chain-resident-r5.json` |
| `parent` | `peds_asthma_parent_anxiety_v1/parent_tara_johnson_v1/run6/redit/chainbuild-t25/24-uv_pad` | `redit/chain-t25.json` |
| (no staging copy) Kevin | `peds_asthma_parent_anxiety_v1/nurse_kevin_lee_v1/run1/chainbuild-recipe6/19-uv_pad` | `chain-kevin6.json` |
| (no staging copy) family partner | `ed_chest_pain/ed_chest_pain_spouse_adult/run3/chainbuild-r4/19-uv_pad` | `chain-sp3-r4.json` |

The chain recipes were never committed; they existed only in the station store. They are copied
here under `chains/`, together with `replays.json` from `f784bfd3b`.

Rebuilding the packs with `build_high_tier.py` from those chain outputs, in a scratch directory:

| Pack | Command flags beyond `--src`, `--out`, `--stem`, `--source-label` | Result |
|------|------|--------|
| Robert | defaults | all four files byte-identical |
| peds parent Aisha | defaults | all four files byte-identical |
| physician | `--matte 0.28 --min-roughness 0.54 --env-map-intensity 0.82` | all four files byte-identical |
| Kevin | `--env-map-intensity 0.88` | all four files byte-identical |
| family partner | `--matte 0.28 --min-roughness 0.54 --env-map-intensity 0.82` | normal, roughness and manifest identical; **albedo differs** |

The family partner albedo is not the spouse chain albedo. Decoding it and comparing pixels, it
matches the 2048 albedo embedded in the shipped `mpfb-family-partner-adult.glb`, upscaled to 4096
with LANCZOS and saved as WebP quality 95, method 4 (mean absolute difference 0.000). That matches
its source label, "cc0-case-skin-albedo-plus-m4-4k-pore-normal". Its normal and roughness come from
the spouse r4 chain output.

Robert's a39 chain includes three `bake` steps (views face, face34L, face34R) that read edited
candidate images from `redit/candidates/` by SHA prefix. Those three candidate PNGs are copied to
`robert-a39-bake-inputs/candidates/`. Their sidecar JSON files were left out because they record a
personal path; each sidecar names the route "RE-imagine" and "grok imagine image_edit".

## What is on this branch

| Path | Contents | Size |
|------|----------|------|
| `apps/ui-xr/public/generated-humanoids/skin-high/mpfb-gown-ed-robert-hayes/` | Robert's 4K pack and manifest, not in index; normal map in the asset store | about 18 MB |
| `docs/_archive/high-res-skin-4k/staging-4k/{robert,physician,parent}/` | the 4096 PNG inputs to the packer, copied from the M4 staging folder | about 78 MB |
| `docs/_archive/high-res-skin-4k/minimax-h3/` | station pipeline from `f784bfd3b`: 263 files, each verified identical to its blob in that commit | about 1.5 MB |
| `docs/_archive/high-res-skin-4k/chains/` | five chain recipes and `replays.json` | 36 KB |
| `docs/_archive/high-res-skin-4k/robert-a39-bake-inputs/` | three bake candidate PNGs and `src-render.json` | about 3 MB |
| `docs/_archive/high-res-skin-4k/m4-local-scripts/skin-high-more/` | uncommitted Dec 27 comparison and portrait scripts from the M4 |  small |
| `docs/_archive/high-res-skin-4k/m4-local-scripts/station-untracked/` | untracked station scripts `p18z51/iris_width.py`, `p18z87/collar.py`, `p18z91/flip.py` | small |
| `docs/_archive/high-res-skin-4k/portrait-harness/__tmp_portrait_harness.ts` | the uncommitted portrait capture harness | 8 KB |

From the `f784bfd3b` pipeline, 51 tracked files were left out: 18 `.log` files, 32 PNG crops under
`redit/`, and `redit/p18z57/interim-shas.json`. The last one records SHA-256 pins of GLB files, which the repository thinning gate refuses in newly added JSON files; it remains available in `f784bfd3b`. The pipeline is restored under `docs/_archive/` rather than its original path, because
`biome.json` lints `tools/**` TypeScript and JavaScript and the archived files were never checked
against current rules.

The station scripts are eye, collar and mesh-label probes from the November eye work, not part of
packing 4K skin. They are kept because they existed only on the M4.

The portrait harness imports the loader by an absolute path inside
`/Volumes/files/src/ocl-skin-high-more/`, and that module has since moved to
`packages/openclinxr/xr-asset-loading-lib/skin-high/`. It is kept as a record and will not run
unchanged. The comparison scripts `cmp.py`, `cmp2.py`, `cmp3.py`, `uvcheck.py` and `uvsheet.py`
also contain absolute M4 paths.

## Large files and the asset store

The pre-commit large-file guard refuses any file over 5 MiB and points to the asset store, so the
seven files over that limit are recorded in `tools/openclinxr/asset-store/runtime-assets.json` and
gitignored, the same way the shipped 4K packs are:

- `apps/ui-xr/public/generated-humanoids/skin-high/mpfb-gown-ed-robert-hayes/normal.png`
- `docs/_archive/high-res-skin-4k/staging-4k/{parent,physician,robert}/albedo.png` and `normal.png`

Their bytes were copied into the local store at `/Volumes/files/openclinxr-assets/store`. They were
**not** published with `pnpm assets:publish-ci`, because that pushes extra
`refs/openclinxr-assets/<blob>` refs to GitHub and this branch was authorised as the only new ref.
Until those seven blobs are published, a clone from GitHub gets their manifest entries and SHA-256
values but not the bytes; `pnpm assets:materialize` can restore them only on a machine whose local
store already holds them, which today means the M4. Robert's `albedo.webp`, `roughness.png` and
`manifest.json`, and the three staging `roughness.png` files, are under the limit and committed
directly.

## How to rebuild or add a pack

Rebuild Robert's pack from the archived staging inputs and confirm it matches:

```sh
mise exec -- python3 tools/openclinxr/asset-pipeline/skin/case-skin/build_high_tier.py \
  --src docs/_archive/high-res-skin-4k/staging-4k/robert \
  --out /tmp/robert-skin-high --stem mpfb-gown-ed-robert-hayes \
  --source-label m4-minimax-skin-station-robert-a39-4k-cc0-pore-relief
cmp /tmp/robert-skin-high/normal.png apps/ui-xr/public/generated-humanoids/skin-high/mpfb-gown-ed-robert-hayes/normal.png
```

Use `staging-4k/parent` for Aisha with label `m4-minimax-skin-station-parent-t25-4k-cc0-pore-relief`.
For the physician, use `staging-4k/physician`, label
`m4-minimax-skin-station-resident-r5-4k-cc0-pore-relief-matte`, and add
`--matte 0.28 --min-roughness 0.54 --env-map-intensity 0.82`.

To add another character, prepare 4096 albedo, normal and roughness PNGs in one directory, run the
same command with that character's stem, and write to
`apps/ui-xr/public/generated-humanoids/skin-high/<stem>/`. Add the stem to `index.json` only when the
pack should be served. Do not pass `--update-index` for a pack that should stay unused. Store large
textures through the asset store (`pnpm assets:ingest`) as #807 and #810 did, rather than committing
them. See "Large files and the asset store" above for what that means on this branch.

To regenerate the 4K maps themselves, the station pipeline is in `minimax-h3/` and the recipes are in
`chains/`. Replay with `python3 -m optimise.redit_chain --run <run> --chain <chain.json> --out <dir>`
from the station directory, as `optimise/replay.py` does. See the gaps below: the run inputs are not
on this branch.

## Why Robert was excluded

The #810 description says: "Robert Hayes is intentionally excluded: the prepared 4K pack renders
paler and blotchier on the cheeks than the shipped 2K skin." Commit `16a2495f3` says only "Robert
Hayes stays out of the high tier." No other record of the exclusion was found. The pack is preserved
here unchanged for review; whether it can be improved is **unknown**.

## The nine differing binaries

The local branch `claude/minimax-skin-station` ends at `d26ff9d99`, which is no longer on GitHub.
`f784bfd3b`, in main's history, has the same commit message, author time and tree content except for
nine GLBs under `apps/ui-xr/public/generated-humanoids/`. The two commits have different parents and
different parent trees, so they are parallel copies, not one rewritten from the other. Neither
commit is an ancestor of the other.

| GLB | `d26ff9d99` blob / bytes | `f784bfd3b` blob / bytes |
|-----|--------------------------|--------------------------|
| `mpfb-clinical-nurse-adult.glb` | `45851800da` / 12,469,880 | `a283b1c466` / 12,477,104 |
| `mpfb-clinical-physician-adult.glb` | `29d7fc51bf` / 12,563,880 | `138b40b506` / 12,618,432 |
| `mpfb-family-partner-adult.glb` | `a30863e835` / 33,145,212 | `aa9eafa203` / 31,816,816 |
| `mpfb-gown-adult-patient.glb` | `553e527964` / 10,369,932 | `ba68f4809e` / 10,316,520 |
| `mpfb-gown-ed-robert-hayes.glb` | `3d44040b45` / 30,237,200 | `f9ccc12f90` / 30,184,040 |
| `mpfb-ob-patient-aisha.glb` | `8e87f0cfbf` / 22,215,192 | `0c57f6cd04` / 22,269,564 |
| `mpfb-peds-nurse-kevin.glb` | `57f05fe84b` / 22,723,964 | `ca700524ad` / 20,179,696 |
| `mpfb-peds-patient-child.glb` | `26709cdc9f` / 35,332,016 | `6c3d7bb5af` / 35,332,712 |
| `mpfb-street-adult-male.glb` | `5673828b5e` / 20,791,828 | `f7134e563a` / 20,738,460 |

These GLBs are not tracked on current main; they are in the asset store, and the current store
entries point to blob ids different from both versions above. Which of the two historical versions
is better was **not assessed**. Neither version is copied to this branch.

## Provenance and licences

- Every skin-high manifest records `licence: CC0-1.0`.
- The station's Vitruvian base normal, used by `ops/normal_base.py` (`s4096p`, and `s4096pm` for the
  body), comes from the Vitruvian Project and Antonia mesh, both recorded as CC0-1.0 in the station's
  local `provider-cache/skin-base/vitruvian/PROVENANCE.json`.
- The station's base skin table names MakeHuman skins01, skins02, system assets and Vitruvian
  light/African as CC0.
- Robert's run1 provenance says the run made no provider calls. Robert's bake candidates are
  recorded as grok imagine image edits; their licence terms were **not checked**.
- The parent t25 chain starts from `redit/skins/t10` with `"source": "h3"`, unlike the other four,
  which start from `control` with `"source": "cc0"`. Whether t10 contains provider-generated imagery
  is **unknown**.

## Known gaps

The branch alone can rebuild the Robert, physician and Aisha packs byte-for-byte from
`staging-4k/`, and holds Kevin's and the family partner's packed textures through the asset-store
refs. It cannot regenerate the 4K maps from scratch, because the chain inputs are not included:

- Run inputs `base/` (including `mesh.npz`), `control/` and `regions/` for each actor, about 10 to
  17 MB per directory, except the parent run's `regions/`, which is about 207 MB because of
  `shading-proxy3.npy` (192 MB).
- The parent chain's start skin `redit/skins/t10/`, about 21 MB.
- The Vitruvian base normals `s4096p/normal.png` (about 24 MB) and `s4096pm/normal.png` (about 19 MB).
- MakeHuman base skins under `provider-cache/skins/`.
- Robert's render sources `redit/src/*.png` (about 3.5 MB), which fed the candidate edits.

Including all of these would push the branch well past 200 MB, so they were left on the M4.

## Left only on the M4

- `/Volumes/files/src/OpenClinXR/.claude/worktrees/minimax-skin-station/.openclinxr-local/minimax-skin-store/`
  (about 77 GB): chain inputs, intermediate steps, renders and candidate sidecars.
- `/Volumes/files/src/OpenClinXR/.claude/worktrees/minimax-skin-station/.openclinxr-local/provider-cache/`:
  Vitruvian base normals, MakeHuman skins, garments, eyes.
- `/Volumes/files/src/OpenClinXR/.claude/worktrees/minimax-skin-station/tools/openclinxr/asset-pipeline/skin/minimax-h3/redit/`
  (about 3.3 GB untracked): renders, trial GLBs, logs, grade galleries, and copies of tracked files
  under `p18z87/mine/` and `p18z92/mine/`.
- `/Volumes/files/src/ocl-skin-high-more/.openclinxr-local/`: staging originals (copied here),
  `cmp.out`, UV sheets, comparison crops, `provider-cache/`, and `is74-more-compare/` portraits and logs.
- The station worktree's 11 modified tracked docs and its other untracked docs, which are unrelated
  to skin.

