# FlashTex: relightable mesh texturing with LightControlNet

- URL: https://arxiv.org/abs/2402.13251
- Citation: Deng et al., "FlashTex: Fast Relightable Mesh Texturing with LightControlNet", arXiv 2402.13251 (ECCV 2024)
- Retrieved: 2026-11-20
- Answers: RQ2

## Extract (paraphrased from abstract)

- Method "disentangles lighting from surface material/reflectance" so the textured mesh can be relit.
- LightControlNet: a ControlNet-based text-to-image model that takes the desired lighting as a conditioning image.
- Stage 1 generates a few consistent reference views of the mesh under known lighting; stage 2 runs SDS-based texture optimisation that separates material from lighting.

## Facts established

1. To get material (albedo) rather than shaded appearance, FlashTex conditions generation on explicit, known lighting and then optimises the material through a renderer. Prompting alone is not the mechanism.
2. Generation happens in rendered view space on the mesh, not on the UV atlas.
