Pose-bound browser-encoded Ward diagnostic

The Mac runs the pinned 4× MSAA animated Aisha Ward at 1792×1792 per eye.
The browser creates one VideoFrame atlas and two eye crops in the same
task as the render. It then feeds two HEVC VideoEncoders and attaches the
immutable render pose to the paired output. Application code transfers
compressed access units to the Go gateway via an owned loopback endpoint.
The gateway verifies session generation and exact stereo identity before
using the existing WebTransport relay.

Mac source gate
  bash from the trusted source lane with its run-hardware.py guard.
  node source/ward-encoded-ladder.mjs --out ./mac-qualification \
      --orig-ward ABSOLUTE_SOURCE_LANE/ward --rates 30,60,90 \
      --bitrate-mbps 12 --yaw-deg 4
  Count later-eye completions only within the fixed 12-second window after
  a 5-second warmup. Retain drain and outstanding offers separately.

Physical Quest
  bash transport/build.sh --lane-transport ABSOLUTE_SOURCE_LANE/transport
  Q72_WARD_LIVE_PACER=pose Q72_WARD_LIVE_POLL=long \
  Q72_WARD_PAIR_TIMEOUT_MS=60 Q72_WARD_RX_QUEUE3=1 \
  Q72_WARD_DIAGNOSTIC_PATCH=ABSOLUTE_THIS_DIRECTORY/receiver-queue.patch \
  sh run-quest.sh ABSOLUTE_SOURCE_LANE --rates 90 --dwell 32 --bitrate 12

  The existing off-head control owns the port 60612 bootstrap and restores
  proximity settings after closing its tab. Media uses the existing direct
  5 GHz WebTransport route. The receiver queue is optional and age bounded
  while a fresher pair exists. ALTERNATIVES: omit pose scheduling to use the
  fixed Mac timer, omit long poll for one-shot pose polls, use Q72_WARD_RX_QUEUE2=1
  to test two decoded pairs, omit both receive queue flags for latest-only.
  The default encoder admission depth is 2. The experiment can also request 3.

This proves application-level ownership, draw and pacing measurements.
WebCodecs requests hardware acceleration but device selection and internal
copies need independent instrumentation. It does not score optical quality,
worn tracking/comfort or compositor scan-out.
