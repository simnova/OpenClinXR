Quest decoded stereo pairing and draw queue experiment

Baseline is the prior pose-driven, long-poll browser HEVC Ward producer.
Source render is 1792x1792 per eye, 4x bound MSAA, 12 Mb/s per eye,
with +17% horizontal and +12% vertical overscan. Every hardware arm
uses the same source/certificate-bound WebTransport and :60612 origin.

Use a wired ADB development connection and the pre-existing local
5 GHz relay route. Build the source gateway once using
  bash ../ward-encoded/transport/build.sh --lane-transport SOURCE_LANE/transport
Run one arm with
  sh run.sh SOURCE_LANE --dwell 32 --batch-max-sec 140
Set Q72_WARD_RX_FAST_INDEX=1 for indexed frame-submission receipts;
Q72_WARD_RX_MATCH=1 enables bounded decode pairing with exact epoch and
pose sequence; Q72_WARD_RX_AGE30=1 or Q72_WARD_RX_AGE40=1 replaces the
20 ms ready-queue limit while a fresher pair is available. These flags
are diagnostic opt-ins. Preserve the same three ready slots per arm.

Run python3 score.py BATCH_DIRECTORY=TREATMENT to emit one compact
JSONL row plus compressed raw traces. The per-arm fresh-pair rate
uses the whole XR callback window after 5 seconds of warmup, including
any silent periods. The decode join uses exact receiver pose sequence
and carried Quest sample timestamp, with a 250 ms trailing trim for
source-accepted identity comparisons. The projection scorer separately
joins every coverage attempt by codec epoch and sequence. Ready-to-draw
age and decode skew are measured on the Quest clock, separate from
gateway timing. The test runs stationary, off-head, with signed
capture-camera offsets. It measures app draw submission.

Observations
------------
The indexed receiver at 30 ms cleared 85.5 fresh pairs/s in both trials.
Exact pairing at 30 ms cleared it in two of three 45 s trials. In the
failed repeat the gateway timed out writing eye L for pose 1247.
The next encoded offer was a stereo key pair for pose 1258, 386.4 ms
after the failed offer on the same gateway clock. Browser recovery and
the gateway stall still need separate attribution.

pacing.jsonl contains timings, settings, and payload digests. Browser
driver URLs in the archived browser trace are redacted. result.json
is the summary used by BothyBoard.
