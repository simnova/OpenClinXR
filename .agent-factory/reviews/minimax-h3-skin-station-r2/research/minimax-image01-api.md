# MiniMax image-01 image-to-image API (official, older model)

- URL: https://platform.minimax.io/docs/api-reference/image-generation-i2i.md
- Retrieved: 2026-11-20
- Answers: RQ1

## Extract (paraphrased)

- Endpoint `POST /v1/image_generation`; model enum `image-01`, `image-01-live`. No H3 here.
- `subject_reference` array; each item `type` "Currently only supports `character` (portrait)" plus `image_file`. Guidance: "upload a single front-facing portrait photo."
- `aspect_ratio` default 1:1; options 1:1, 16:9, 4:3, 3:2, 2:3, 3:4, 9:16, 21:9. width/height 512-2048, divisible by 8; aspect_ratio wins if both given.
- `prompt_optimizer` boolean, default false.
- `response_format` url (expires in 24 hours) or base64.
- `seed` int64 for reproducibility; `n` 1-9.
- Moderation: `metadata.failed_count` = images blocked by content safety; status 1026 = sensitive content in prompt.

## Facts established

1. In image-01 the reference image is an identity (character/portrait) reference, not an edit source. Feeding a UV crop as "subject" asks for a portrait of that subject. INFERRED: this matches the measured failure of returning shaded photographic faces, if any stage used image-01 semantics or the same training prior carried into H3.
2. image-01 allowed `prompt_optimizer: false`; H3 edits do not (see minimax-h3-api-guide.md).
3. Hosted output URLs expire after 24 h (image-01).
