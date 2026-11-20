# OpenRouter: MiniMax H3 Image model page and image-generation guide

- URLs: https://openrouter.ai/minimax/minimax-h3-image/llms.txt ; https://openrouter.ai/docs/guides/overview/multimodal/image-generation.md
- Retrieved: 2026-11-20
- Answers: RQ1

## Extract (paraphrased)

Model page:
- `minimax/minimax-h3-image` (and `-highspeed`) via `POST https://openrouter.ai/api/v1/images`; required `model`, `prompt`.
- `input_references`: up to 16 images (https URL or base64 data URL) for image-to-image.
- `aspect_ratio` enumerated list including 1:1, 3:4, 4:3, 9:16, 16:9, 21:9 and `auto`; `resolution` 1K/2K/4K; `size` tier or explicit pixels; `output_format` jpeg/png/webp; `n` 1-10. Unlisted values are rejected.
- No parameter for prompt enhancement, seed, or mask is listed.
- Only provider: MiniMax. Pricing $1.50/M image-input tokens, $3.80/M image-output tokens; failed generations not billed. Not available via EU in-region routing.

Guide:
- References go in `input_references` (`type: "image_url"`). Count "varies by provider".
- A `markup` transparent-PNG overlay for region-targeted edits exists but is honoured only by models with markup-guided editing (example given: an OpenAI model); MiniMax is not named.
- `provider.zdr: true` restricts to zero-data-retention endpoints (request fails if none qualify). `data_collection: "deny"` excludes training endpoints, which "may still retain prompts".
- URL responses expire after 24 h.

## Facts established

1. OpenRouter exposes no way to pass `disable_prompt_enhanced`, a seed, or a mask to MiniMax. INFERRED: OpenRouter edits therefore inherit MiniMax's always-on enhancement and are not seed-reproducible.
2. No `size` parameter guarantees pixel-exact output dims matching the input crop; `size` is passed through only "where the provider supports" it (INFERRED from the guide wording).
3. Retention controls exist (`zdr`, `data_collection`); whether MiniMax qualifies for ZDR is not stated.
