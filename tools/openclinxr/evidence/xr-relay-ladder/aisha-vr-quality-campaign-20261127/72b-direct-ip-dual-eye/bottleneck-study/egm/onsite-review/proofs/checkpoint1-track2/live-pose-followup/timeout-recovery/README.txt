Off-head Ward HEVC recovery experiment

A 132 ms hold on one asynchronous stereo POST is followed by a deliberate
whole-pair admission rejection. This drives the real rekey requirements
through the stale-generation rejection branch. Keep the delayed rejection
separate from a natural one-eye QUIC write deadline when interpreting results.

Recreate from the existing Ward source and dedicated test lane.

  bash bundle/prepare.sh --lane-transport ABSOLUTE_SOURCE_LANE/transport
  sh warm/prepare.sh
  export Q72_FAULT_GWDIR="$PWD/.fault-gwbuild"
  Q72_FAULT_AFTER_ADMITTED=1800 Q72_FAULT_HOLD_MS=132 sh run-fault.sh \
    ABSOLUTE_SOURCE_LANE --dwell 45 --batch-max-sec 300
  Q72_FAULT_AFTER_ADMITTED=1800 Q72_FAULT_HOLD_MS=132 \
    Q72_FAULT_MJSDIR="$PWD/.warm-source" Q72_FAULT_ARM=arm-warm sh run-fault.sh \
    ABSOLUTE_SOURCE_LANE --dwell 45 --batch-max-sec 300

The warm patch preserves healthy encoder sessions and their decoder
configuration until the next complete key pair, and advances the recovery
epoch. The default producer stays stock. The test uses the same 4x MSAA,
1792x1792/eye, 12 Mb/s per eye, 90 Hz request, exact-match 30 ms receiver
and WebXR origin port 60612 as the predecessor.

Use verification/verify.py against each rung for a matching gateway pose,
decode sample, stereo draw identity, yaw-projection coverage and local
timings. Use analysis/score.py on each batch for pacing and the archive.
The earliest representative stock recovery took 99.85 ms from rejection
return to first successful complete key pair. Warm arms took 26.87 and
31.73 ms. Quest fresh-draw gaps fell from 239.3 ms to 161.9 and 160.2 ms.
One stock repeat had another in-window reset. Both completed warm arms
missed 85.5 fresh Hz outside the stall; throughput remains provisional.
