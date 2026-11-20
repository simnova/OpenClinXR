# Hallucination Score for generative super-resolution

- URL: https://arxiv.org/html/2507.14367v2
- Citation: "Hallucination Score: Towards Mitigating Hallucinations in Generative Image Super-Resolution", arXiv 2507.14367
- Retrieved: 2026-11-20 (first ~100k characters of the HTML read)
- Answers: RQ4

## Extract (paraphrased)

- Principle 1: output content that could not plausibly degrade back into the low-resolution input is a hallucination. The paper does not implement this as an explicit downsample-and-compare test.
- Principle 2: severity grows with semantic difference or perceptual anomaly versus ground truth.
- PSNR and SSIM correlate positively with the score (they favour blur); no-reference metrics (MUSIQ, sharpness) correlate negatively; LPIPS and DISTS are weakly aligned. DINO features correlate most strongly.
- Score: GPT-4o rates 1-5 from LR, SR, and GT images with a structured prompt; trained proxies (CNN, DINO-HS, Qwen2.5-VL-7B) for speed.
- 11-user study, 276 images: GPT-HS within one point of human majority on 79.7%; inter-user Spearman 0.54.

## Facts established

1. Standard fidelity and perceptual metrics do not separate "added plausible detail" from "invented content"; a semantic-feature comparison (DINO) tracks it best in this study.
2. INFERRED adaptation for this pipeline: low-pass the edited crop to the input's band and compare to the input (degradation consistency); invented lips/eyes or rotation fail that check, while pore-band detail passes.
