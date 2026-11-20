# Delighting / albedo estimation: RGB-X and Marigold-IID

- URLs: https://arxiv.org/abs/2405.00666 ; https://huggingface.co/prs-eth/marigold-iid-lighting-v1-1
- Citations: Zeng et al., "RGB<->X: Image decomposition and synthesis using material- and lighting-aware diffusion models" (SIGGRAPH 2024); Ke et al., Marigold IID (arXiv 2505.09358)
- Retrieved: 2026-11-20
- Answers: RQ2

## Extract (paraphrased)

RGB-X:
- RGB->X: diffusion model estimates per-pixel albedo, roughness, metallicity, and lighting; focus is interior scenes.
- X->RGB: synthesises images from full or partial intrinsic channels.

Marigold-IID lighting v1-1:
- Outputs albedo, diffuse shading, non-diffuse residual (linear space, 0-1).
- "trained to perform HyperSim decomposition" (HyperSim is a synthetic indoor dataset; INFERRED from general knowledge, the card does not say).
- Recommends longer side 768 px. Fine-tuned from Stable Diffusion 2. Licence CreativeML Open RAIL++-M (use-based restrictions); Marigold code repo is Apache-2.0.
- No statement about faces or skin.

## Facts established

1. Off-the-shelf albedo estimators exist and could delight a shaded model output as a post-step. Both are trained on indoor-scene data; skin performance is unmeasured in these sources.
2. INFERRED: a delight post-step removes shading but does not undo invented structure (lips/eyes) or the upright rotation; it addresses one of the five measured failures.
3. Marigold-IID weights are RAIL++-M, not permissive OSI; RGB-X weights licence not checked here.
