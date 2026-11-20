# Portilla-Simoncelli parametric texture statistics

- URL: https://www.cns.nyu.edu/~lcv/texture/
- Citation: Portilla and Simoncelli, "A Parametric Texture Model based on Joint Statistics of Complex Wavelet Coefficients", IJCV 40(1):49-71, 2000
- Retrieved: 2026-11-20
- Answers: RQ4

## Extract (paraphrased)

- Texture described by "a minimal set of statistical measurements": pixel moments (mean, variance, skew, kurtosis, range) plus steerable-pyramid coefficient statistics across nearby positions, orientations, and scales (products, magnitude products, relative phase). 710 parameters in the examples.
- MATLAB textureSynth on GitHub; colour extension 2013. Licence not stated on the page.

## Facts established

1. Per-band (steerable-pyramid) statistics are an established way to describe texture at each scale. INFERRED: comparing fine-band energy and statistics of an edited crop against a skin exemplar measures "added detail", while coarse-band change against the input measures structural drift. No published source found that applies this to texture-edit QA specifically.
