# Live Ward capture and Quest pacing

The Mac renders the pinned one-actor ward with the real 4× MSAA geometry and live animation. Headset samples feed each stereo render. The producer applies a fixed in-room translation to the first eye midpoint, preserves the subsequent physical pose deltas, and expands the source projection by 17% horizontally and 12% vertically. A diagnostic yaw cycle shifts the source camera by 0°, +1°, −1°, +4° and −4° on top of physical tracking.

## Reproduce

Build with `sh producer/build.sh --orig-lane ABSOLUTE_SOURCE_LANE all`. Use the existing source lane with the sealed assets, viewer, Metal shader and Go bridge. The build places diagnostic overlays under `producer/build` and leaves the source files intact.

Run the guarded physical Quest batch using `python3 integrated/run-ward-ladder.py ABSOLUTE_LIVE_POSE_FOLLOWUP ABSOLUTE_SOURCE_LANE --rates 20,45,60,72,90 --dwell 32 --bitrate 12`. Use `Q72_WARD_PAIR_TIMEOUT_MS=60 Q72_WARD_VT_LIMIT_BYTES=190000` to match the rate-controlled treatment. Pass `Q72_WARD_CAPTURE=atlas` to use the single WebGL stereo atlas readback. The default uses two Canvas 2D eye reads.

The Quest bootstrap uses port 60612. The harness removes that reverse mapping before media and restores the headset proximity setting on exit. Media uses the pinned direct 5 GHz route and the run owns only its tab, listener, temporary certificate and gate.

Run `python3 integrated/archive-ward-runs.py ABSOLUTE_BATCH_DIR ...` to produce one JSONL row per rung plus compressed raw witnesses. The scorer joins fresh receiver receipts to completed source frames by codec epoch and pose sequence. It checks each capture-matrix digest and reports XR callbacks separately from unique stereo draws within the full post-warmup XR window.

Both capture backends read pixels on the Mac before sending them over loopback to native hardware VideoToolbox. The off-head results measure app-layer reprojection and paint submission. They provide no measurement of compositor presentation, worn comfort, or ward optics.
