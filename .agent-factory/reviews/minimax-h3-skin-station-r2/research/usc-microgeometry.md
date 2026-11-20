# Measurement-Based Synthesis of Facial Microgeometry (USC ICT)

- URL: https://vgl.ict.usc.edu/Research/Microgeometry
- Citation: Graham, Tunwattanapong, Busch, Yu, Jones, Debevec, Ghosh, Computer Graphics Forum 32(2), Eurographics 2013
- Retrieved: 2026-11-20
- Answers: RQ3, RQ4

## Extract (paraphrased)

- Adds microstructure to a mesostructure-level face scan using detail synthesised from exemplar skin patches scanned at much higher resolution (10 um macro photography with polarised gradient illumination, per the SIGGRAPH 2012 poster summary).
- Synthesis is constrained texture synthesis via Image Analogies: exemplar patch A' and a blurred version A, where A matches the target's mesostructure.
- Measured skin samples downloadable as "MeasuredData.zip" (74.8 MB). No licence stated on the page.

## Facts established

1. Published method for adding skin micro-detail without inventing structure: keep the low-frequency target, synthesise only the high-frequency residual from exemplars, conditioned on the blurred band. This is the band-split idea in RQ4 applied as a generator.
2. The measured data has no stated licence. INFERRED: not usable in the repo without asking USC ICT.
