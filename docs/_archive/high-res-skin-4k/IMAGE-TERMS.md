# Image provenance and terms for the 4K skins

This note records how the AI-edited images behind two archived 4K skins were made, and what the
published terms say about them. It is a record of sources and findings, not legal advice.

Sources were read on December 29, 2026. Quotes are short excerpts. The full terms are not copied here.

## Assets

| Asset on this branch | How the AI images entered it | Suggested label |
|---|---|---|
| Aisha, peds parent (`staging-4k/parent/`, and the shipped pack `mpfb-peds-parent-aisha`) | The t25 chain starts from `redit/skins/t10`, which descends from MiniMax H3 Image edits made through OpenRouter. t10 is on this branch under `chain-inputs/parent/redit/skins/t10/`. | CC0 base, modified with MiniMax H3 Image, AI-generated |
| Robert Hayes (`robert-a39-bake-inputs/candidates/`, `staging-4k/robert/`, and the pack `mpfb-gown-ed-robert-hayes`) | The a39 chain bakes three Grok Imagine image edits into a CC0-derived skin. | CC0 base; AI-generated, Created with Grok |

The base skins are recorded as CC0 in each run's `base/base-pick.json`: `onlytheghosts_middle_aged_eurasian_female` for the parent, and MakeHuman `middleage_caucasian_male` for Robert. CC0 can waive only rights the person applying it holds. A CC0 label on the base does not settle the terms of a later AI edit.

## How Aisha's images were made

Checked read-only against the parent run6 records in the M4 station store.

- The t25 recipe starts from `redit/skins/t10` and records `"source": "h3"`.
- t10 was written on November 20, 2026, at 13:23 ET. Its recipe starts from `redit/rebuild-t4/16-tzone` and only applies seam fades, lip detail and full skin maps. Those steps do not call an image provider.
- The t4 chain starts from `target-fit/fit`. That directory keeps the material file of `route-E4r`, named `minimax_skin_parent_tara_johnson_v1_E4r.mhmat`, whose licence line is `CC0 base + MiniMax H3 output (terms UNKNOWN, see Q4)`. The fitted albedo is not byte-identical to the `route-E4r` albedo, so the fit changed pixels, but the material file ties the start skin to E4r.
- `route-E4r` was written on November 20, 2026, at 03:05 ET. The run6 calls in `calls/` are dated November 20, 2026, from 02:45 to 03:03 ET. They request model `minimax/minimax-h3-image`. The successful ones are routes E0, E1, E2, E3, E4, E4r, E5 and S. Route E6a was refused (HTTP 400) and returned no image.
- The t4 chain bakes eight candidates. Their sidecars name these calls, all on November 20, 2026, ET:

| View | Candidate prefix | Call | Route | Call record time (ET) |
|---|---|---|---|---|
| hand | `7697d726` | RE-hand | RE | 04:28 |
| face | `bf636e06` | RE-face-2 | REv2 | 04:36 |
| face34L | `ad004a05` | RE-face34L | REv3 | 04:41 |
| face34R | `2efe98ab` | RE-face34R | REv3 | 04:41 |
| neck | `2e77776c` | RE-neck | REv3 | 04:41 |
| palm | `aa0cdc17` | RE-palm | REv4 | 04:54 |
| uarm | `ad6c5541` | RE-uarm | REv5 | 05:00 |
| legs | `c1cf0c9d` | RE-legs | REv5 | 05:00 |

- Every one of those call records requests `minimax/minimax-h3-image`, and each successful record has `is_byok: false`. The archived client posts to `https://openrouter.ai/api/v1/images`. So these images came through OpenRouter's hosted route, not a MiniMax key of our own.
- Two further run6 calls, RE-face and RE-face-5, used the same model. Their candidates are not among the eight baked by t4.

The raw call records are not copied to this branch. t10 is copied under `chain-inputs/parent/redit/skins/t10/`.

## How Robert's three images were made

- The three candidate PNGs in `robert-a39-bake-inputs/candidates/` are byte-identical to the station copies named by the a39 bake steps: `c19553e4` (face), `8861ed49` (face34L) and `027cb712` (face34R).
- Each sidecar records route `RE-imagine` and a source beginning `grok imagine image_edit (grok-4.5 driver)`, followed by a local Grok session path. The path is omitted here.
- The sidecar file times are November 22, 2026: 12:39 ET for the face image, and 12:52 ET for the left and right three-quarter images.
- Robert's run2 provenance says: "render-space H3 age-line edit for Robert (item 17s, operator approval 2026-11-22)." The only run2 call record, `RE-face`, is dated November 22, 2026, at 12:36 ET. It requested `minimax/minimax-h3-image` and failed with HTTP 404, returning no images. The three baked candidates are the Grok Imagine edits, not MiniMax outputs.
- Robert's run1 provenance says the run made no provider calls. The bake source renders are Blender renders of a CC0-derived skin.

## Sources

| Source | URL | What was read |
|---|---|---|
| OpenRouter Terms of Service, last updated August 31, 2026 | https://openrouter.ai/terms | Sections 5.7, 5.8 and 6.1 |
| OpenRouter model page for MiniMax H3 Image, released November 10, 2026 | https://openrouter.ai/minimax/minimax-h3-image | Provider list |
| OpenRouter provider page for MiniMax | https://openrouter.ai/provider/minimax | Linked MiniMax terms URL |
| MiniMax Open Platform Terms of Service, effective December 20, 2026 | https://platform.minimax.io/protocol/terms-of-service | AI Output, user obligations, intellectual property |
| Archived MiniMax Open Platform Terms, snapshot of November 18, 2026, effective March 30, 2026 | https://web.archive.org/web/20261118123540/https://platform.minimax.io/protocol/terms-of-service | Same sections, for the version in force in November |
| MiniMax-H3-Image Community License, dated November 10, 2026 | https://raw.githubusercontent.com/MiniMax-AI/MiniMax-H3-Image/main/LICENSE | Territory, output clauses, Exhibit A |
| Grok consumer terms, last updated October 27, 2026 | https://x.ai/legal/terms-of-service | User content, attribution, AI disclosure |
| Grok consumer FAQ | https://x.ai/legal/faq | Ownership and commercial use |
| Grok brand guidelines | https://x.ai/legal/brand-guidelines | Attribution phrase |
| Grok acceptable use policy, effective August 14, 2026 | https://x.ai/legal/acceptable-use-policy | Competing models, provenance metadata |

The URL linked from OpenRouter's MiniMax provider page is `https://www.minimax.io/platform/protocol/terms-of-service`. On December 29, 2026 that URL showed MiniMax's home page. The platform terms were read at `https://platform.minimax.io/protocol/terms-of-service`.

## Findings

### OpenRouter

OpenRouter does not decide ownership of model output. Section 6.1 says: "Your ownership rights in the Output are set forth in the Model Terms for each Model you use." The same section gives OpenRouter a non-exclusive licence to use User Content "solely in connection with operating and providing the Service".

Section 5.8 says: "OpenRouter does not modify, waive, or limit any Model Terms unless expressly stated in writing."

Section 5.7 says some model providers do not authorize users located in certain countries or regions, and that users may not access those restricted models through the service.

The model page says MiniMax H3 Image "is hosted by one provider" and "is served by 1 provider on OpenRouter: MiniMax."

### MiniMax Open Platform Terms

The live terms are effective December 20, 2026, which is after the November 20 images. The ownership sentence reads: "As between you and us, and to the extent permitted by applicable laws, you retain your ownership rights in Client input and generated content." MiniMax may use that input and generated content to provide, maintain, develop and improve its services.

Section V asks a user who offers services based on the platform's deep synthesis technology to add identifiers and "place a prominent mark" on generated or edited content saying that deep synthesis technology was used. The same section bars using "the Service or any of its outputs or results to improve any other artificial intelligence model." If the United States is selected as the service region, the extra limits named there are about ITAR and HIPAA content, not a general ban on using outputs.

The November 18, 2026 archive snapshot is the terms effective March 30, 2026. It has the same ownership sentence and the same deep-synthesis marking sentence. Its list of prohibited uses does not include the clause about improving other AI models. That clause is in the December 20, 2026 text.

### MiniMax-H3-Image Community License

This licence is dated November 10, 2026. Section VI.4 says: "MiniMax claims no rights over the Outputs you generate."

The applicable territory is worldwide except the European Union, the United Kingdom, the Republic of Korea and the United States. Section V.4 says the works or their outputs may not be used, reproduced, modified, distributed or displayed outside that territory. Section V.3 says outputs may not be used to improve any other artificial intelligence model, other than MiniMax-H3-Image or its derivatives.

The acceptance clause covers use "including through any Hosted Service", and the definition of Output includes use "through Hosted Service". Exhibit A, item 12, treats as unacceptable the generation or dissemination of content in a public environment "without clearly and prominently disclosing that such information and/or content is machine-generated."

Whether this community licence governs images made through MiniMax's own hosted API, reached through OpenRouter, is not settled by the texts read here. One reading is that the Open Platform Terms apply to that hosted use, and that only MiniMax can confirm which terms govern. This note does not decide that.

### Grok

The consumer terms say: "as between you and SpaceXSI, you retain your ownership rights to the User Content." They also say that when using Output, "you are required to obtain our permission and attribute your generation of the Output to the Service, as detailed in our Brand Guidelines." A separate disclosure clause says users may be required to apply a disclosure that content was generated or altered by artificial intelligence.

The FAQ says users own the outputs, may use generated images "including for commercial use", and asks for attribution as provided in the brand guidelines.

The brand guidelines say that if Grok was used to generate images, attribute them "wherever the Grok-generated material is published or distributed" with the phrase "Created with Grok".

The acceptable use policy bars using the service or any output to develop machine learning models or products that compete with SpaceXSI, and bars "Stripping, altering or circumventing embedded provenance metadata or watermarks."

The consumer terms page says "Last Updated: October 27, 2026 (previous version)". A November 2026 version of the Grok terms was not verified.

## Labels

Suggested labels, recorded here and in the archive docs:

- Aisha / parent t25 output: **CC0 base, modified with MiniMax H3 Image, AI-generated**
- Robert a39 output and the three bake candidates: **CC0 base; AI-generated, Created with Grok**

On this branch, those two skin-high manifests now carry the labels above. The source labels still contain `cc0` and were not changed:

- `apps/ui-xr/public/generated-humanoids/skin-high/mpfb-peds-parent-aisha/manifest.json`
- `apps/ui-xr/public/generated-humanoids/skin-high/mpfb-gown-ed-robert-hayes/manifest.json`

Those manifests are generated by `build_high_tier.py`. On this branch the packer takes `--licence`, and its default is still `CC0-1.0`, so a rebuild of Aisha or Robert must pass the label above. They are also the provenance sidecars of the asset-store entries, and the archived rebuild checks compare them byte for byte. Only the `licence` field changed; the texture hashes recorded in the manifests, and the texture bytes, are unchanged. Aisha's pack on main, published through #810, still records `licence: CC0-1.0`.

## Status and open questions

- t10 is included on this branch at Patrick's decision on December 29, 2026. The question of whether the hosted OpenRouter route or the MiniMax-H3-Image Community License governs the output is still open. MiniMax has not been asked.
- It is unresolved whether the Community License, including its exclusion of the United States, EU, UK and Korea, applies to output from the hosted API.
- The platform terms in force on November 20, 2026 appear, from the November 18 snapshot, to be the March 30, 2026 text. Later versions can differ, as the December 20 text does on model improvement.
- The Grok terms in force on November 22, 2026 were not checked against a November version.
- Whether the deep-synthesis marking sentence, or Grok's attribution request, requires a visible mark on these skin textures, as opposed to a published image, is not decided here.
- Aisha's finished 4K skin on main is still labelled CC0.
