# Headset streaming and Aisha's appearance: findings, 22-27 November 2026

What was learned from rendering a scene on an M1 Max Mac, sending it to a Quest 3 as HEVC video, and improving the Aisha character for it. These are results to reuse, not a plan or active work.

The figures come from the notes written during that work. They were not measured again for this summary.

## Best settings found

| Setting | Value | Status |
|---|---|---|
| Picture | 4096x2048, both eyes side by side | Used throughout |
| Video | Hardware HEVC, 24 Mbps, speed priority on, RealTime off | Highest bitrate that held up on the headset |
| Edge smoothing | 2x MSAA | Default in the demo |
| Edge smoothing, alternative | 4x MSAA at 90 fps | Best result on the Mac: about 32% less error on a moving door than 2x. All 64,800 frames decoded. Never tested on a headset at 90 fps. |
| Frame delivery | Show the newest frame | Default |

On the Quest over USB, 24 Mbps with a 120 Hz stream and a 120 Hz display gave about 100 new image pairs per second. The display itself did not reach a steady 120, so 120 Hz stayed optional.

An early headset run with 4x MSAA missed its delay limit. The later 90 fps result is from the Mac only, so it needs a headset test before it becomes the default.

## Tried and not adopted

| Idea | Result |
|---|---|
| Temporal anti-aliasing and upscaling (Three.js TAAU, pmndrs, MetalFX) | More error on moving edges than plain full-resolution rendering. Whether it was faster varied between tests. |
| 1.5x supersampling | Too slow: 25.8 ms per frame at p95 |
| Holding two frames in a queue | About 10 more new pairs per second, but about 8 ms more delay |
| Filtering keyframe flicker on the headset | Flicker fell 47-49% in frozen tests. The live runs missed the freshness and delay limits. |
| Shorter encoder rate windows | Smaller peak packets, but 40-45% more keyframe flicker |
| Waking on encoder events instead of polling | 1.7-1.9 ms faster at p95. One run was slower at p99. |
| Sending Metal NV12 frames to the encoder | 1.6-2.3 ms faster at p95. One frame was lost in the first pair of runs. |
| 32 Mbps | 8.6% less edge error in one comparison, not repeated |

The last three are worth another look. The others should not be repeated without a new reason.

## What a person saw in the headset

One wearer reported that tracking felt very smooth, that door trim and lashes looked better, and that the virtual floor seemed about 4 inches too high. The floor height is an estimate and was still open when the notes ended.

## Aisha's appearance

- **Sleeve and collar gaps:** the body mask hides skin that the shirt does not fully cover. A trial model shows 237 of those skin faces again. Visible sleeve gaps fell from 2,788 to 205 pixels across ten poses, with the body shape, skeleton and animation unchanged. Small collar facets remain. It was checked on the Mac only and never replaced the shipped model.
- **Start position:** 1.55 m from the patient read better than 2.40 m.
- **Eyes:** gaze aimed at the point between the wearer's eyes, applied after the authored motion, worked on both the Mac and the headset.
- **Hair and trousers:** Margaret Toigo's CC0 hair textures and wool trousers were fitted to Aisha during this work.

## If this work resumes

Compare 2x and 4x MSAA on a worn headset at 90 fps, three minutes per run in the order 2x, 4x, 4x, 2x. First confirm that both the session and the display really run at 90 Hz. The launcher used in November forces 120 Hz and needs changing. Check the floor height in the same session.

## Where the evidence is

In the local asset store, under `headset-streaming-notes-2026-11/`:

- the full notes, inside a copy of `PROJECT_STATUS.md` as it stood on 27 November
- the final campaign's summary and closing review
- the sleeve trial's result, and its model (SHA-256 begins `6288a5e3`)

The raw captures are 74 GB on the original Mac, in the Codex work folder `xr-source-bridge-20261120-app`, under `tools/openclinxr/evidence/xr-relay-ladder/`. Most are not in git or backed up by this repository.
