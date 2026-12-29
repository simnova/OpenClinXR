# From-scratch chain inputs

These files are the inputs the five archived skin chains read. They were copied from the M4
station store on 2026-12-29. The repository is public, so only material whose recorded licence
allows redistribution is included.

## What each chain reads

Traced from `minimax-h3/optimise/redit_chain.py`, the ops it calls, and the five recipes in `../chains/`.

| Chain | Start | Run inputs included here |
|-------|-------|--------------------------|
| Robert a39 | `control` | `robert/base`, `robert/control`, `robert/regions`, `robert/plan.json`, `robert/redit/src`, `robert/redit/verts` |
| Kevin recipe6 | `control` | `kevin/base`, `kevin/control`, `kevin/regions`, `kevin/plan.json` |
| Resident r5 | `control` | `resident/base`, `resident/control`, `resident/regions`, `resident/plan.json` |
| Spouse r4 | `control` | `spouse/base`, `spouse/control`, `spouse/regions`, `spouse/plan.json` |
| Parent t25 | `redit/skins/t10` | `parent/base`, `parent/regions`, `parent/plan.json`, and `parent/redit/skins/t10/` |

Shared: `provider-cache/skin-base/vitruvian/xfer/s4096p/normal.png` (default base of `ops/normal_base.py`) and `xfer/s4096pm/normal.png` (the `body_base` every chain names).

Per run, the chain reads:

- `base/mesh.npz` and `base/base-atlas.png`
- `control/albedo.png`, `control/normal.png`, `control/roughness.png`, and the control `.mhmat` (copied forward by the ops)
- `regions/body-mask.png`, `regions/lips.png`, `regions/face-mask.png`, `regions/regions.json`, `regions/zones.png`, and the four forearm masks `forearm_hand_{L,R}-{0,1}-mask.png`
- `plan.json`, read by `body_tone` for `toneLab`

`base/base-pick.json` is included as the licence record of the MakeHuman or Vitruvian skin each base atlas was built from. The chain does not read it.

Robert's bake steps also read `redit/src/*.png`, `redit/verts/*.npz`, and three candidate PNGs. The candidates are already on this branch under `../robert-a39-bake-inputs/candidates/`. They are not duplicated here.

Not included, because the chains do not read them: region `*-alt.png`, `*-crop.png` and `*-guide.png`, the parent's `regions/shading-proxy3.npy` (192 MB, a gates cache) and `genital-mask.png`, renders, candidates other than the three already archived, intermediate chain builds, logs, and the MakeHuman source skins. The chains start from the derived `control/` atlases, which record those skins in `base-pick.json`.

## Licences

- Control `.mhmat` files record `license CC0`.
- Each `base/base-pick.json` records `"license": "CC0"` for the source skin: MakeHuman `middleage_caucasian_male` (Robert), `young_caucasian_male2` (Kevin), `middleage_african_male` (resident), Vitruvian `vitruvian_african_mc` (spouse), and `onlytheghosts_middle_aged_eurasian_female` (parent).
- `data/base-skins.json` in the archived pipeline names MakeHuman skins01, skins02, system assets and the Vitruvian light/African skins as CC0.
- `provider-cache/skin-base/vitruvian/PROVENANCE.json` records CC0-1.0 for WithinAmnesia/Vitruvian-Project and the Antonia mesh.
- Robert's `redit/src` renders are Blender renders (`render.json`, stage `render`). The recorded render command used skin `run1/skins/recipe-vh`, whose chain starts from `control` with `"source": "cc0"` and has no bake step. Robert's run1 provenance says the run made no provider calls.
- Robert's three bake candidates are grok imagine image edits. The suggested label is **CC0 base; AI-generated, Created with Grok**. See [IMAGE-TERMS.md](../IMAGE-TERMS.md). They were not added again here. They were already committed earlier under `../robert-a39-bake-inputs/candidates/`.

## Parent t10

Parent `redit/skins/t10/`, the start skin of the t25 chain, is included at Patrick's decision on December 29, 2026. The ten files are the ones the t25 chain copies forward from the start skin: `albedo.png`, `normal.png`, `roughness.png`, `coverage.png`, `fade-L.png`, `fade-R.png`, `lip-fields.png`, `redit-weight.png`, `tzone.png`, and `minimax_skin_parent_tara_johnson_v1_E4r.mhmat`. `lip-fields.png` is also read by the vermilion `normal_lowband` step. Raw call records, session paths, the other H3 candidates and the rest of the station store are not included.

The `.mhmat` is unchanged and still records `license CC0 base + MiniMax H3 output (terms UNKNOWN, see Q4)`. The corrected label, **CC0 base, modified with MiniMax H3 Image, AI-generated**, is in `LICENCE.txt` beside it. The question of whether the hosted OpenRouter route or the MiniMax-H3-Image Community License governs this output is still open, and MiniMax has not been asked. See [IMAGE-TERMS.md](../IMAGE-TERMS.md).

## Not included

- The original MakeHuman source skin PNGs, because the chains do not read them.

## Restore

After `pnpm assets:materialize`, from the repository root:

```sh
A=docs/_archive/high-res-skin-4k/chain-inputs
mkdir -p .openclinxr-local/provider-cache/skin-base
cp -R "$A/provider-cache/skin-base/vitruvian" .openclinxr-local/provider-cache/skin-base/
# Robert's bake candidates, already tracked on this branch:
mkdir -p "$A/robert/redit/candidates"
cp docs/_archive/high-res-skin-4k/robert-a39-bake-inputs/candidates/*.png "$A/robert/redit/candidates/"
```

Each actor directory then has the layout the chain expects (`base/`, `control/`, `regions/`, `plan.json`, and for Robert `redit/src` and `redit/verts`). Pass it as `--run`.
