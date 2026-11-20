# MiniMax H3-Image model card and launch post

- URLs: https://huggingface.co/MiniMaxAI/MiniMax-H3-Image ; https://minimax.io/blog/minimax-h3-image
- Retrieved: 2026-11-20
- Answers: RQ1

## Extract (paraphrased)

Model card:
- Licence: "MiniMax-H3-Image Community License Agreement"; the prompt expander (PE) is under the same agreement. Some uses need separate written authorization (Section IV, application form). The card does not summarise output ownership.
- 33.1B-parameter single-stream diffusion transformer (50 layers, hidden 5376); text encoder is the Qwen3-VL encoder from MiniMax-H3. VAE: 16x spatial downsampling, 24 latent channels; 2x2 patches so each token covers 32x32 pixels. Distilled to 6 steps, no classifier-free guidance.
- Download sizes: transformer BF16 68.65 GB, text encoder 66.7 GB, VAE 2.34 GB, optional PE model (NVFP4) 17.9 GB.
- Runs in Diffusers (`DiffusionPipeline`), SGLang, vLLM-Omni, LightX2V, DiffSynth-Studio, ComfyUI. Listed hardware: NVIDIA H200, RTX PRO 6000 Blackwell, AMD MI350X.
- Editing with up to 16 references, addressed in prompts as `<Picture 1>`, `<Picture 2>` in upload order.
- Prompt enhancement is offered as the hosted Context-IR service or the local `MiniMax-H3-Image-PE` expander, i.e. a separate step.
- Masks/inpainting: not mentioned.

Blog:
- Open-weight model built on H3; text-to-image, reference generation, editing; "up to 16 reference images"; 4K in under 10 s.
- Post-training list includes "PE" (not expanded on the page).
- No mention of albedo, UV maps, PBR or game assets.

## Facts established

1. Prompt enhancement is a separable component (local PE model or Context-IR service). INFERRED: running the open weights locally would allow edits without the enhancer, which the hosted edit endpoint does not allow. Weights total ~138 GB before PE, so this needs datacentre-class GPUs, not this Mac.
2. Each latent token covers 32x32 px. INFERRED: pore-scale detail (a few pixels at 1K-2K crops) lives below the token grid and is produced by the VAE decoder, so pixel-exact preservation of an input crop is not guaranteed by architecture.
3. The licence is a custom community licence, not OSI/CC0; output-use terms need a read of the LICENSE file before outputs ship in a repo asset (not read here).
