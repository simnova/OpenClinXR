# Render-space texturing: TEXTure and SyncMVD

- URLs: https://arxiv.org/abs/2302.01721 ; https://arxiv.org/abs/2311.12891 ; code https://github.com/LIU-Yuxin/SyncMVD
- Citations: Richardson et al., "TEXTure: Text-Guided Texturing of 3D Shapes" (SIGGRAPH 2023); Liu et al., "Text-Guided Texturing by Synchronized Multi-View Diffusion" (SIGGRAPH Asia 2024)
- Retrieved: 2026-11-20
- Answers: RQ2

## Extract (paraphrased from abstracts)

TEXTure:
- Uses a pretrained depth-to-image diffusion model and paints the 3D model from multiple viewpoints.
- Single views look plausible but generation randomness causes inconsistency across the object; a trimap of "progression states" (keep / refine / generate) drives a modified sampling to give seamless texture.
- The abstract does not state the rationale for not painting the UV directly.

SyncMVD:
- Prior project-and-inpaint methods produce inconsistent texture; root causes named as "asynchronous diffusion and insufficient information sharing among views."
- Fix: views share denoised content at every step, blended "in the texture domain" across overlapping views.
- Code is MIT licensed, built on Stable Diffusion 1.5 + ControlNet depth/normal, PyTorch3D projection (from search summary of the repo; repo not opened).

## Facts established

1. The main published line of 2D-diffusion texturing generates in rendered camera views of the mesh (where the model's photographic prior is valid) and back-projects into UV. The UV atlas is a blending target, not the image the model sees.
2. INFERRED: rotating the face island upright is a partial step toward "show the model something photo-like"; these methods go further and render the shaded/conditioned mesh, which also brings the lighting-baking problem (see paint3d.md, flashtex.md).
