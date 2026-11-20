# OMGTex: diffusion facial UV textures and UV misalignment

- URL: https://arxiv.org/html/2605.25778
- Citation: Xiao, Qiu, Ye, Han, "OMGTex: One-stage Multi-style Facial Texture Reconstruction without Geometry Guidance", arXiv 2605.25778
- Retrieved: 2026-11-20
- Answers: RQ2, RQ4

## Extract (paraphrased)

- Diffusion models give diverse textures but "lack explicit UV constraints, leading to UV misalignment."
- Observed failures: eyes open where they should be closed; facial components shifted vertically.
- Prior diffusion methods (UV-IDM, Ultr-Avatar, FreeUV) condition on partial UV textures projected from a fitted 3DMM. Ultr-Avatar adds a diffusion model to "explicitly decouple lighting effects from albedo."
- OMGTex: LoRA on FLUX.1-dev conditioned on the face image; at inference a landmark detector trained on UV textures measures landmark offset from canonical UV positions and an L2 energy term steers denoising toward the correct layout ("gradient-guided refinement").
- ControlNet conditioning was tried, conflicted with other conditions, and scored worse (PSNR, SSIM, LPIPS, FID, L2) in their ablation.

## Facts established

1. Even a UV-trained facial texture model needs an explicit layout constraint to keep features where the UV says they are; invented/moved eyes and lips are a documented failure class.
2. Landmark distance from canonical UV positions is a published, automatable check for structural drift (RQ4).
3. Albedo/lighting separation in this literature is done by a dedicated model (Ultr-Avatar), not by prompt.
