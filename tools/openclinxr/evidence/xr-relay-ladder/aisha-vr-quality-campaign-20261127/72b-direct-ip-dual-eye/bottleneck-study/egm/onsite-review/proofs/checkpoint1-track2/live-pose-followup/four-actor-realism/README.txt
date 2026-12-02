Four-actor Ward comparison on a physical Quest 3

Both routes use the pinned Ward and coverage-card actor. The local fixture
adds three independently skinned copies with distinct poses, clip phases,
and live shadow casters. The reports record the different native and
streamed eye rasters and motion conditions.

Stage private copies and check the served routes before headset use.

  sh hardware/stage.sh
  sh hardware/run-mac.sh 4 --cpu-preflight
  sh hardware/run-native.sh 4 --cpu-preflight

Run serially with one available headset. Each arm restores the device
settings and removes its owned origin route and tab.

  sh hardware/run-mac.sh 1 --dwell 32 --batch-max-sec 140
  sh hardware/run-mac.sh 4 --dwell 32 --batch-max-sec 140
  sh hardware/run-native.sh 4
  sh hardware/run-native.sh 1

Repeat the four-actor arms in reverse route order for confirmation. Pass
each Mac batch directory as --mac BATCH_DIR=ACTORS and each standalone
receipt as --native WORKER_RESULT=ACTORS to proof/score.py. This produces
per-run JSONL and sanitized, digest-checked measurement series. Exit 1
means one or more valid arms missed the screen.

The original Mac one-actor control used the stock launch-encoded.sh
with the same receiver options, transport and depth. Both four-actor
relay runs missed 85.5 fresh stereo pairs/s. Supersampling stays gated
pending source timing attribution.
