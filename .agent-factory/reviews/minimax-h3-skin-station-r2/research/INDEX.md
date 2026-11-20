# Research index: MiniMax H3 skin station, review r2

Retrieved 2026-11-20. RQ1 MiniMax/OpenRouter API; RQ2 UV-space texture prior art and delighting; RQ3 non-model skin detail sources; RQ4 detail-vs-invention metrics. INFERRED marks claims not read in a source.

| file | establishes | RQ |
|---|---|---|
| minimax-h3-api-guide.md | H3 edits always apply prompt enhancement; no masked edits; aspect `auto` chosen by enhancer unless `size` pinned; default 4K JPEG; `revised_prompt` exposes the rewrite | 1 |
| minimax-h3-weights-and-blog.md | Open weights (33.1B DiT, ~138 GB with encoder) under a custom community licence; PE is a separable model; 32x32 px per latent token | 1 |
| minimax-image01-api.md | image-01 `subject_reference` is portrait/character only; `prompt_optimizer` defaults false there; URLs expire in 24 h | 1 |
| openrouter-h3.md | OpenRouter exposes no enhancement switch, seed, or mask for MiniMax; up to 16 `input_references`; ZDR / data_collection routing flags | 1 |
| paint3d.md | 2D diffusion bakes lighting into textures; delighting and UV inpainting needed dedicated UV-trained models | 2 |
| flashtex.md | Albedo obtained by conditioning on known lighting and optimising material through a renderer, not by prompt | 2 |
| render-space-texturing-texture-syncmvd.md | Mainline methods generate in rendered views and back-project to UV; UV is the blend target | 2 |
| uvmap-id.md | Off-the-shelf SD fails on UV maps (no UV data in training); fix is UV fine-tune; segmentation structure metric | 2, 4 |
| omgtex.md | UV-trained models still misplace eyes/features; landmark-to-canonical-UV energy fixes and measures it | 2, 4 |
| delighting-rgbx-marigold.md | Off-the-shelf albedo estimators (indoor-trained, RAIL++-M weights for Marigold) as a possible post-step | 2 |
| makehuman-assetpacks.md | Official MakeHuman skins and system assets are CC0, in hm08 layout | 3 |
| mpfb-skin-materials.md | MPFB enhanced/layered skins add procedural bump, colour and roughness variation as shader nodes | 3 |
| cc0-texture-libraries.md | ambientCG and Poly Haven are CC0 but hold no human skin pore maps | 3 |
| texturingxyz-terms.md | Texturing.xyz forbids open-source release and AI use without written authorization | 3 |
| usc-microgeometry.md | Published micro-detail synthesis keeps low band, synthesises high band from exemplars; data has no stated licence | 3, 4 |
| hallucination-score.md | PSNR/SSIM/LPIPS do not separate detail from invention; DINO features and degradation consistency do better | 4 |
| portilla-simoncelli.md | Steerable-pyramid per-band texture statistics as a basis for band-split comparison | 4 |

## Not found

- RQ1: MiniMax output licence/ownership terms and output retention period for H3 (API guide is silent; LICENSE file on Hugging Face not read). Whether MiniMax qualifies for OpenRouter ZDR.
- RQ1: Any MiniMax statement on behaviour with non-photographic inputs (UV atlases, flat albedo) or on auto-rotating inputs.
- RQ2: A primary source that applies a general-purpose hosted image-edit model directly to an unwrapped UV atlas and reports success. All sources found either render views and back-project, or fine-tune on UV data.
- RQ3: A primary CC0 human skin pore/micro-normal map from a major library. MakeHuman skin packs' map channels not confirmed.
- RQ3: A published Blender procedural pore method beyond MPFB's own materials (only commercial Superhive/Gumroad shaders surfaced).
- RQ4: A published metric aimed at texture-edit QA (added detail vs invented structure). Closest: hallucination-score.md (super-resolution), UV landmark/segmentation metrics (uvmap-id.md, omgtex.md); band-split use is INFERRED.
