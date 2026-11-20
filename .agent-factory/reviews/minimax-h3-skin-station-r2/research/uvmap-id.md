# UVMap-ID: diffusion fine-tuned for UV maps (SMPLitex baseline)

- URL: https://arxiv.org/html/2404.14568v2
- Citation: "UVMap-ID: A Controllable and Personalized UV Map Generative Model", arXiv 2404.14568 (ACM MM 2024); code github.com/twowwj/UVMap-ID
- Retrieved: 2026-11-20
- Answers: RQ2

## Extract (paraphrased)

- Off-the-shelf Stable Diffusion "often fails to generate any correct UV maps."
- Stated cause: web-scraped training data rarely contains real UV texture maps; faces are also a known weak point of Stable Diffusion.
- Remedy: fine-tune a pretrained text-to-image model on a small UV set (~750 maps, 5 per identity) with a DreamBooth-style prior-preservation loss, plus a face-fusion module using face-recognition embeddings. They also built CelebA-HQ-UV (~5k UV/identity pairs).
- Baseline SMPLitex (DreamBooth-style fine-tune on a few SMPL-layout texture maps) "often fails to keep UV structure".
- Metrics: Inception Score on UV and on renders; Semantic Structure Preservation (human-parsing segmentation of generated vs ground-truth UV); face-recognition identity score; CLIP-text.
- Lighting in generated UV maps is not discussed.

## Facts established

1. A general image model has no learned prior for an unwrapped UV layout; the published remedy is a UV-layout fine-tune, and even a fine-tuned baseline drifts in structure.
2. Segmentation-based structure preservation (parse the output, compare to the expected layout) is a published metric for "did the model move or invent anatomy in UV space" (relevant to RQ4).
3. INFERRED: hm08 layout is not SMPL; the published fine-tunes are not usable as-is on hm08 islands.
