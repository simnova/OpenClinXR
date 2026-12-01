# Lane 72B — Superagent Checkpoint 1 Disposition

**Date:** 2026-12-01  
**In response to:** `CHECKPOINT-1-HANDOFF.txt` (worktree `72b-onsite-benchmark`, branch `codex/72b-onsite-benchmark`) and `runs.jsonl` lines 1–235  
**Supersedes:** Phase 1–3 gate lock in `SUPERAGENT-DIRECTIVE-ONSITE.md` **only** to the narrow diagnostic scope defined below.

---

## 1. Formal Decisions

| Gate / Workstream | Decision | Status / Rule |
|---|---|---|
| `Q72_SCHED_BUNDLE` (Darwin P-core QoS) | **REJECT (keep default-off)** | E-core preemption hypothesis is cleanly falsified (`mac-abba`: `16.4/16.4/16.7/16.7 ms`; `quest-abba`: `On3 14.9 ms / 3 gaps` vs `Off4 14.8 ms / 2 gaps`). Do not promote or iterate on QoS. |
| `awdl0` coexistence toggles & stock-Quest USB Ethernet | **CLOSE / DO NOT PURSUE** | Coexistence entry predicate was not met (`SKIPPED`); stock Quest reports `adb` only (`BLOCKED_UNKNOWN`). |
| Full Transport Qualification (Release Gate) | **HOLD (`PENDING_DEDICATED_LINK`)** | Unchanged. Strict release thresholds (`≤12.5 ms` where applicable on dedicated link, `0` cutoffs, echo `≤6 ms`) remain locked until a dedicated 5/6 GHz AP or wired host link is available. |
| Scoped On-Site Diagnostic (Track 1 + Track 2 below) | **`GO_PROVISIONAL_DIAGNOSTIC`** | Authorized strictly as **non-qualifying diagnostic evidence** on Mac loopback (Track 1) and `ap1` 5220 MHz (Track 2) so the on-site Quest 3 window answers the live WebXR + clinical realism question. |

*Note on adjudication:* Grok 4.7's hour-one review and Muse's offline scorer fix (`FAIL` on the complete matched `On3 vs Off4` pair) are accepted and archived as the final Phase 1 record.

---

## 2. Evidence-Based Root-Cause Summary (Why the Plan Pivots Here)

Two separate phenomena were collapsed into the wire-only gate, and both are already localized in the committed evidence:

1. **The `>30 ms` gaps originate inside Go's `time.After` sleep/GC loop on the Mac — not in QUIC, `ap1`, or Quest:**
   - In `runs.jsonl:235` (`onsite-quest-a-handoff-gap-join`), across **all four** treatment Quest gaps `>30 ms` (`35.4–46.5 ms`), `previousPairHandoffDurationMs` was only **`0.42–2.03 ms`** (`previousSlowestEyeWriteMs = 0.35–1.88 ms`), while **`priorReturnToNextEntryMs` was `28.98–41.32 ms`**.
   - In `fixture-replay/main.go:728-749`, the only execution between `SendPair(s-1)` returning and `SendPair(s)` entering is `<-time.After(deadline.Sub(now))` (Go `gopark` + Darwin `kevent`), running alongside **376 MB/min** of per-pair `lcp`/`rcp` heap copies in `transport/server.go:917-918` and `10,800` stream/goroutine creations/min.
   - Matching `30.9–33.5 ms` `hostEntryAgainstNominalRelease` overshoots appeared on **radio-free Mac loopback** (`mac-abba/result.json`). `hour-spin` (`offerSpinGuardMs=1`) still parked on `time.After` for the first ~9–10 ms.

2. **The `14.8–16.7 ms` adjacent `receiptGapP95Ms` floor is VBR packetization math — not a broken link:**
   - `receiptCadence p95` mirrors `hostReturnCadence p95` within `0.1–0.2 ms` on both radio-free Mac loopback (`16.30–16.73` → `16.40–16.70 ms`) and Quest `ap1` (`14.88–15.11` → `14.80–14.90 ms`).
   - In `qs1-2/3` and `qs3-2` (`runs.jsonl:195-203`), `packetizeSpanP95Ms` (`5.05–5.80 ms`) accounts for ~100% of `writeP95Ms` (`4.81–5.72 ms`), while socket queue wait (`0.57–0.78 ms`) and syscall wall (`0.09–0.14 ms`) are sub-millisecond.
   - Because variable-size HEVC pairs serialize in `~0.4 ms` (`p05`) to `~5.5 ms` (`p95`), a small pair followed by a large pair produces an adjacent completion gap of `11.11 + (5.5 - 0.4) ≈ 16.2 ms` (followed by a `~6 ms` gap, preserving exact `90.00 Hz` mean).
   - **Metric correction:** Stop blocking diagnostic progress on adjacent wire-only `receiptGapP95Ms ≤ 12.5 ms`. Track **schedule-referenced arrival jitter** (`arrival[i] - (t0 + i * 11.111 ms)`), **`>30 ms` stalls**, and **actual WebXR compositor/display misses**.

3. **Upstream Mac components are already green in `runs.jsonl`:**
   - Dual-VT warm 60 s (`mac-vt-warm60-1792`): `5,399/5,400`, `p95 = 7.62 ms`, `0` bursts >30 ms, BT.709 `420v`.
   - `MAC-REALISM-v1` (`mac-room-combined-125-stablepcf`, `1.25×` SSAA `4200×2200` + `4× MSAA` + `4096×4096` 29-tap `stable-pcf`): `6.19–6.21 ms` GPU p95 across two 600-frame repeats (`<6.5 ms` budget), post-HEVC MAE `1.80–2.12`.
   - WebGPU color parity (`mac-webgpu-frozen-firstkey-output709`): `outputBt709: true` halved decode MAE (`5.40 → 2.67`).
   - Quest dual-decode over `ap1` 5220 MHz (`sharing-5ghz-square-*`): already verified `90.0` paired decodes/s (`5,400/5,400`, `pairReceiptToDecodeP95 = 8.4–8.8 ms`).

---

## 3. Authorized Next Sequence

### Track 1 — Time-Boxed Mac Loopback Fix for `priorReturnToNextEntryMs` (>30 ms Pauses)
*Scope: Mac-only, radio-free loopback, observer-off ABBA with matched control. Budget: ~20–30 min before deciding whether to carry to Quest.*

1. **Attribute GC vs `kevent` wakeups (1 short diagnostic run on loopback):**
   - Correlate any `priorReturnToNextEntryMs > 20 ms` directly against `runtime.ReadMemStats` (`NumGC`, `PauseTotalNs`, last pause ns) and `GODEBUG=gctrace=1`.
2. **Test the targeted sender fix (default-off diagnostic flag, loopback ABBA):**
   - **Zero-copy handoff:** eliminate the 376 MB/min `append([]byte(nil), ...)` copies (`transport/server.go:917-918`) by passing immutable fixture/pooled buffers to `SendPairGen`.
   - **Direct Darwin monotonic pacing:** on the `runtime.LockOSThread()` pacer thread, replace Go `time.After` with direct Darwin `mach_wait_until` (or `clock_nanosleep`) + short spin tail so the pacer never parks on Go's `netpoll`/`kevent` timer heap.
   - *(Optional separate loopback arm, only if time permits and kept cleanly isolated)*: **2 persistent L/R unidirectional QUIC streams** framed with the existing `Q72F` header vs `10,800` per-pair stream opens/min.
3. **Track 1 acceptance bar (to carry forward into Track 2):**
   - `5,400/5,400` pairs, `0` sender cutoffs, `priorReturnToNextEntryMs > 20 ms == 0`, and `receiptGapsOver30Ms == 0` across matched treatment loopback arms without regressing write latency or echo. If Track 1 misses, leave it default-off and proceed directly to Track 2 on the sealed baseline sender.

### Track 2 — Scoped `GO_PROVISIONAL_DIAGNOSTIC` on Quest 3 (`ap1` 5220 MHz)
*Scope: Non-qualifying on-site evaluation while the physical Quest 3 is connected. Every artifact must carry `provisionalDiagnostic: true` and `transportQualification: "PENDING_DEDICATED_LINK"`.*

1. **Step 2A — Quest WebXR BT.709 Optical & Overscan Parity:**
   - Apply the verified `outputBt709: true` fix to the Quest WebXR decode/present path.
   - Verify BT.709 limited-range `420v` color parity (no luminance/gamma crush or chroma shift) and asymmetric `1792×1792` overscan reprojection (`0` black-border encroachment under `±1°` and `±4°` yaw).
2. **Step 2B — Live 90 Hz `COMBINED125` Stream + Worn Clinical Realism Evaluation:**
   - Run live Ward (`COMBINED125`: `1.25×` SSAA `4200×2200` + `4× MSAA` + `4096×4096` 29-tap `stable-pcf`, all rungs toggleable—no baked shadows) through the Dual-VT encoder (`1792×1792` per eye, `RealTime=false/default`, `depth=2`, prerolled) over `ap1` 5220 MHz into Quest 3 90 Hz WebXR reprojection.
   - Capture:
     - **End-to-end XR telemetry:** fresh stereo display FPS, Quest compositor frame misses, decode-to-present latency, pose echo RTT, schedule-referenced arrival jitter, and `>30 ms` stall count.
     - **Clinical visual comparison:** matched near/wide optical captures + Patrick's live worn assessment of `COMBINED125` offload vs sealed `QUEST-3-MAX-REF-v1` (skin/ocular fidelity, shadow stability, text/edge sharpness, reprojection comfort).

---

## 4. Hard Guardrails

- **No silent gate relaxation:** No `ap1` run may be marked `PASS` for full transport qualification; `PENDING_DEDICATED_LINK` remains active until a dedicated AP/wired host link is tested.
- **Sealed baselines untouched:** Zero changes to `QUEST-3-MAX-REF-v1`, production defaults, or the sealed fixture.
- **No baked shortcuts:** All `MAC-REALISM-v1` rungs (`COMBINED125`, `stable-pcf`, LOD/actor tiers) remain runtime-toggleable.
- **Checkpoint 2 trigger:** Pause and report back once Track 1 loopback ABBA + Track 2A/2B optical parity and worn `COMBINED125` vs `QUEST-3-MAX-REF-v1` evidence are recorded (or immediately if a hard blocker appears in Step 2A/2B).
