# Reusable humanoid LOD station

The local humanoid LOD station builds a catalog from a standalone rigged GLB with embedded assets. It emits room and approach tiers, a byte-identical copy of the source for full inspection, and independent texture bundles for compatible regions in an anatomy profile. A profile-free build keeps geometry and emits conservative texture tiers. [Station usage](../../../../packages/openclinxr/stations/humanoid-lod/README.md) · [Plan](STATION-REUSABLE-LOD-PLAN.md)

## Generated assets

| Actor | Native GLB | Room GLB | Approach GLB | Face bundle | Room plus face |
| --- | ---: | ---: | ---: | ---: | ---: |
| W2 | 60,060,284 B | 19,591,116 B | 27,000,244 B | 24,695,417 B | 44,286,533 B |
| Tara | 15,791,300 B | 7,320,960 B | 8,533,484 B | 4,864,656 B | 12,185,616 B |

W2's room and approach tiers use 341,776 and 484,188 triangles compared with 534,224 native. Tara retains all 73,012 triangles in both tiers. Tara's body index accessor is an offset into a compressed buffer shared by primitives. The simplifier took its texture-only fallback for that layout. The profile-free Tara run produced a 6,867,748-byte room tier, a source-size approach tier, and no region bundle.

Verified output sizes and SHA-256 digests against every catalog record, including both native references. Malformed GLB input and a W2 profile applied to Tara both failed before writing an output. W2 catalog (local receipt `.openclinxr/evidence/makehuman-meshopt-study/humanoid-lod-station/w2-qualified/manifest.json`) · Tara catalog (local receipt `.openclinxr/evidence/makehuman-meshopt-study/humanoid-lod-station/tara-final/manifest.json`) · Profile-free Tara catalog (local receipt `.openclinxr/evidence/makehuman-meshopt-study/humanoid-lod-station/tara-no-anatomy-final/manifest.json`)

## Matched browser verification

The test uses the app’s skin-aware GLB loader in headless Chromium on Apple M4 Max. Each actor has its own full-detail control and lighting fixture. Captures preserve the camera, pose and lights within each comparison, with front and 55° angles and two key directions. The test sampled W2’s authored speech and blink. Tara played her authored idle with a separate positive speech/blink diagnostic. W2 used three shadow-casting lights and Tara used one in the primary comparison. A separate Tara diagnostic verified three-shadow drawing after consolidating identical texture samplers.

| Actor | 10 ft room worst mean RGB / foreground pixels above 8 | 3 ft approach worst mean RGB / foreground pixels above 8 |
| --- | ---: | ---: |
| W2 | 0.513 / 0.494% | 0.197 / 0.027% |
| Tara | 0.346 / 0.037% | 0.594 / 0.047% |

Both pass the sampled matched-image screen of at most 0.6 mean RGB-code error and at most 1% of foreground pixels above 8. W2's 256-pixel approach passed whole-foreground metrics while missing the cheek, lips and mouth inset. The selected 1024-pixel approach uses the same geometry and passes all of those localized gates. Tara’s 3-foot mean sits close to the threshold. Her first corrected approach cap gave 0.848 / 1.093%, with denim accounting for most of the difference. Increasing just the jeans resolution added about 150 KB in the approach tier and let that tier pass while saving 3.70 MB against a uniform 1024 cap. W2’s initial resize had a dark albedo regression. Explicit linear-light color filtering repaired it, and the corrected 256-pixel albedo matched the W2 reference texels. Initial browser run (local receipt `.openclinxr/evidence/humanoid-lod/verification/preliminary-station/results.json`) · Tara jeans isolation (local receipt `.openclinxr/evidence/humanoid-lod/room/tara-profile-probes/isolation.json`)

## Regional inspection

The browser loads the room asset, requests exactly one face bundle on face intent, and applies it to the already loaded actor. Full-detail control renders run independently. The regional path never requests the catalog's full actor. Disposing the regional upgrade restores the room render exactly in 32 tested pose and light combinations per actor.

At 3 inches, W2's face, eyes, cheek and mouth comparisons passed. Tara's eyes, cheek and mouth inset also passed. Tara's larger lower-face box includes the collar and lower neck and remains outside the fidelity threshold. An independent difference map confirmed the large pixel changes occurred in the collar and lower neck. At 1 foot the face-specific checks for both actors passed, with differences remaining on the neck and body. A neck, hand or whole-body inspection can select the full tier. Tara neck and collar diagnostic (local receipt `.openclinxr/evidence/humanoid-lod/asset/tara-lips-diagnostic/report.json`)

The direct room-to-face transfer is 44.29 MB for W2 and 12.19 MB for Tara. Adding the separately packaged approach GLB raises total asset response bodies to 71.29 MB and 20.72 MB, respectively.

The tested catalog sizes and distances are specific to these actors and capture conditions. Regional output for a new actor requires a compatible anatomy profile. The station can build texture tiers without one. This study used desktop rendering. Physical headset behavior and clinical readiness require separate evidence.

The final matrix contains 448 records, including 128 exact full-detail repeats and 64 exact room rollbacks. The measured artifacts match the outputs of the two built-in profiles byte for byte. Comparison viewer (local receipt `.openclinxr/evidence/humanoid-lod/verification/inspect.html`) · Render receipt (local receipt `.openclinxr/evidence/humanoid-lod/verification/results.json`) · Catalog equivalence (local receipt `.openclinxr/evidence/humanoid-lod/verification/canonical-catalog-equivalence.json`) · [Model Vetting instructions](../../../../apps/arena/model-vetting-studio/README.md#humanoid-lod-evidence)

[Station experiment ledger](STATION-REUSABLE-LOD-EXPERIMENTS.jsonl) summarizes the three published station trials. Paths under `.openclinxr` refer to generated local receipts.
