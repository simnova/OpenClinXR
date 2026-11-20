# Paint3D: lighting-less texture diffusion

- URL: https://arxiv.org/abs/2312.13913
- Citation: Zeng et al., "Paint3D: Paint Anything 3D with Lighting-Less Texture Diffusion Models", arXiv 2312.13913 (CVPR 2024)
- Retrieved: 2026-11-20
- Answers: RQ2

## Extract (paraphrased from abstract)

- Goal: textures "without embedded illumination information" so they can be relit.
- Stage 1: a pretrained depth-aware 2D diffusion model renders views of the mesh; multi-view fusion projects them into a coarse UV texture.
- That coarse texture has holes (2D models cannot cover the whole 3D shape) and illumination artefacts (2D models do not separate lighting).
- Stage 2: two models trained for UV space: a UV inpainting diffusion model for "shape-aware refinement of incomplete areas", and a separate model that removes illumination artefacts (UVHD, acronym not expanded in the abstract).

## Facts established

1. A general 2D image diffusion model bakes lighting into texture even when it is asked to paint a texture; Paint3D needed a dedicated, separately trained model to remove it.
2. UV-space work (hole filling, delighting) was done with models trained on UV maps, not with a general image model applied to the unwrapped atlas.
3. INFERRED for this pipeline: a prompt change to "flat unlit albedo" asks a general model to do what Paint3D trained a dedicated model for.
