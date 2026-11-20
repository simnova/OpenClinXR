# MiniMax H3-Image API guide (official)

- URL: https://platform.minimax.io/docs/guides/image-generation
- Retrieved: 2026-11-20
- Answers: RQ1

## Extract (paraphrased; short quotes marked)

- Models: `MiniMax-H3-Image` and `MiniMax-H3-Image-Highspeed` (same parameters and limits). Text-to-image at `POST /v1/images/generations`; editing at `POST /v1/images/edits`.
- A separate "H3-Image-Context-IR" endpoint returns the enhanced prompt without generating an image (`MiniMax-H3-Image` only).
- Reference images: 1 to 16 via `images[].image_url` (public URL, `mm_file://{file_id}`, or base64 data URI). Upload order sets the "Picture number" used in prompts.
- Input limits: JPG/JPEG/PNG/WEBP/HEIC/HEIF; each file <= 64 MiB; width and height in [128, 8192] px; long/short side ratio <= 4:1; request body <= 64 MiB.
- Not supported: preview images, masked edits, transparent backgrounds.
- Prompt enhancement: on by default for text-to-image; can be disabled with `disable_prompt_enhanced: true`, which then requires explicit width/height or a fixed `X:Y` aspect ratio.
- Edits: "Image edits always apply prompt enhancement." There is no switch to turn it off for edits.
- The prompt actually used is returned per image in `data[].revised_prompt`; it can be edited and resubmitted with enhancement disabled (text-to-image path).
- Prompt limit 32000 characters; with enhancement disabled only about the first 4096 tokens take effect.
- `aspect_ratio` defaults to `auto`, which prompt enhancement decides from content. Custom `X:Y` allowed between 1:3 and 3:1.
- `area` 1K / 2K / 4K (default 4K). Explicit `size` WIDTHxHEIGHT: area 655,360 to 20,000,000 px, ratio 1:3 to 3:1, "the size is never scaled or rounded". Mixing `size` with `aspect_ratio` or `area` returns 400.
- 1 to 10 images per request; output jpeg (default), png, webp.
- Moderation: per-image failure "output image failed content safety check" (code 1027). 200 if at least one image succeeds; 422 if all fail content safety.
- Output retention, URL expiry, and output licence/ownership: not stated on this page.

## Facts established

1. Every edit-mode call is rewritten by MiniMax's prompt enhancer before generation; a prompt such as "flat unlit albedo" is an input to the enhancer, not the final conditioning. The rewrite is observable via `revised_prompt`.
2. No mask input exists, so "inpaint eyelids/lips out of the crop" cannot be done as a masked edit inside this API; it would be a whole-image edit or a separate tool.
3. Default output is 4K JPEG with `auto` aspect ratio. Unless `size` (or a fixed ratio) is pinned, output geometry is chosen by the enhancer. INFERRED: a pipeline that re-registers output to the UV crop must pin `size` and request PNG to avoid resampling and JPEG artefacts.
4. INFERRED, not verified: the guide places reference images on the edits endpoint. If the generations endpoint takes no reference, the only path with enhancement disabled cannot do a detail pass on an existing crop.
