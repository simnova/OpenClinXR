# Humanoid LOD rendering verification

The verification uses the station's public catalog and regional upgrade APIs, the application's GLTFLoader factory, Three r184 and Chromium ANGLE Metal. It compares each actor with its own hash-pinned full-detail GLB. The original W2 source is the 60,060,284-byte lossless PNG/Meshopt asset. The original Tara source is the 15,791,300-byte embedded `transfer-bake/normal-half.glb`.

## Procedure

A neutral ray to each actor's face surface establishes the camera origin for the radius sweep. A fixed 72° perspective and a 1024 × 1024 framebuffer compare 3 inches and 1, 3 and 10 feet. Each sampled radius includes front and 55° views, the original and mirrored key directions, and neutral, open vowel, rounded vowel and blink poses. W2 uses its authored speech and blink clip. Tara uses her authored idle, the previously verified rest-position correction for two tongue keys, and controlled positive face and lash cues. All arms retain the same pose protocol, studio rig and eye treatment per actor. Embedded GLB lights are disabled. W2 uses the three station shadows. Tara uses the established key-only shadow policy with live fill and rim.

The raw color error uses the union of pixels with alpha at least 128 in either framebuffer. The numerical screen requires at most 0.6 mean RGB codes and at most 1% of covered pixels with any channel over 8 codes. Results include errors for projected face, eye, cheek, lips, neck and a tighter mouth inset. At three inches the frame deliberately crops part of the face. The wider Tara mouth rectangle also projects over the collar and lower neck. It stays in the results so the close mouth measurement and the broader visual change can each be inspected.

The browser first loads the isolated source control and establishes exact A/A frames. The staged arm separately requests the station catalog and room GLB, captures the unpatched actor, and requests the face packet once. The packet updates the existing mesh materials. Each close pose is then checked against the same room actor after disposal. The approach tier is measured separately after rollback. The runtime resolves an unknown inspection region to the exact full tier, which is hash-verified on disk. Each staged arm checks HTTP byte counts, SHA-256 and live face and lash weights.

## Calibrated results

| Actor | Full source | 10-foot room tier | 3-foot approach tier | Optional face packet |
| --- | ---: | ---: | ---: | ---: |
| W2 | 60,060,284 B | 19,591,116 B | 27,000,244 B | 24,695,417 B |
| Tara | 15,791,300 B | 7,320,960 B | 8,533,484 B | 4,864,656 B |

W2's whole-foreground room screen at 10 feet measured 0.513 mean RGB codes and 0.494% above 8 codes. At 3 feet, the room tier's mean was 0.678. The 256 px approach averaged at most 0.564 over the actor but exceeded the local thresholds at the cheek, lips and tight mouth inset. The 1024 px approach passed the whole screen at 0.197 mean and 0.027% above 8, and passed each local screen, including 0.143 on the cheek, 0.153 on the lips and 0.181 in the tight mouth inset. The W2 room mesh submits 341,776 beauty triangles against 534,224 at full detail, with 484,188 in either approach texture test.

Tara keeps all 73,012 source triangles at both distances. Stock corrected 256 px room maps narrowly passed 10 feet at 0.590 and 0.107%. Stock 512 px approach maps failed at 3 feet with 0.848 and 1.093%. Raising just the jeans image to 512 px in room and 1024 px on approach added 35,924 and 150,064 bytes, respectively. Those settings yielded 0.346 and 0.037% at 10 feet and 0.594 and 0.047% at 3 feet. The 3-foot mean is close to the 0.6 engineering cutoff. The uniform 1024 px approach scored 0.224 and 0.046% at 12,233,204 bytes. A material mask from the native pose attributes most of the earlier 10-foot texture error to the jeans.

At three inches, the W2 upgrade measured 0.100 mean RGB codes over the visible actor and passed the projected face, eyes, cheeks and lips screens. At one foot its projected face measured 0.068, while the whole visible actor exceeded the screen. Tara's three-inch eye, cheek and tight mouth regions passed. The wider mouth rectangle exceeded the threshold with visible collar and lower-neck softening. Tara's one-foot projected face passed at 0.132. Full resolution remains the inspection fallback for unsupported regions and for examinations requiring the lower neck or full outfit in the same frame.

The direct room-to-face paths transfer 44,286,533 bytes for W2 and 12,185,616 bytes for Tara before the small catalog and HTTP overhead. An additional approach tier is a separately packaged GLB. A route fetching all three payloads transfers 71,286,777 bytes for W2 and 20,719,100 bytes for Tara, so the direct regional path and the separate tier path have different transfer tradeoffs.

## Evidence and reproduction

```sh
export OPENCLINXR_WORKER=1
verification=packages/openclinxr/stations/humanoid-lod/verification
node "$verification/run.mjs" <w2-station-manifest.json> <tara-station-manifest.json>
```

The two pinned controls are stored under `.openclinxr/evidence/makehuman-meshopt-study` in the research worktree. Two station catalogs can be generated locally with `node packages/openclinxr/stations/humanoid-lod/build.mjs --source <file> --out <dir> --profile w2|tara`. The verification accepts `--w2` or `--tara` and one catalog to test one actor. Use `--run-id=<label>` for independent comparisons.

Open `.openclinxr/evidence/humanoid-lod/verification/inspect.html` to switch actors, distances, views, lights and poses. `results.json` contains the raw data and the displayed PNG paths. `contact-sheet.png` collects selected matched views. The superseded 256 px W2 approach is archived in `before-w2-approach1024/`. The earlier rejected visual comparison is archived in `preliminary-station/`. `attempts.jsonl` records the initial embedded-light and sampler failures. Renderer timings and headset fidelity are outside this raster comparison.
