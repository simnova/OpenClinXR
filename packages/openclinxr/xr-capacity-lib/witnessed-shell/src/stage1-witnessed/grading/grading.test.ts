import { describe, expect, it } from "vitest";
import { createRecord } from "@xr-capacity-lib/stage0";
import type { Stage0Frame, Stage0Profile, Stage0Record } from "@xr-capacity-lib/stage0";
import { DUPLEX_AUDIO_CONFIG } from "@xr-capacity-lib/stage1-audio";
import type { AudioCounters, AudioHealthWindow, AudioNodeRecord, DuplexAudioRecord, Stage1Record, Stage1Release } from "@xr-capacity-lib/stage1-audio";
import { WITNESSED_AUDIO_CONFIG, WITNESSED_AUDIO_MEMORY } from "@xr-capacity-lib/witnessed-audio";
import type { WitnessCounters, WitnessRecord, WitnessedAudioRecord } from "@xr-capacity-lib/witnessed-audio";
import { IMMUTABLE_TARGET_WORKLET_SHA256, WITNESSED_PROTOCOL_SHA256 } from "@xr-capacity-lib/witnessed-shell";
import { gradeWitnessedCohort } from "@xr-capacity-lib/witnessed-shell";
import { parseWitnessedStage1Record } from "@xr-capacity-lib/witnessed-shell";
import { gradeWitnessedRun } from "@xr-capacity-lib/witnessed-shell";
import type { WitnessedStage1Record, WitnessedStage1Release } from "@xr-capacity-lib/witnessed-shell";

const hash = "a".repeat(64);
const profile: Stage0Profile = { selectedTargetHz: 90, targetSelection: "target-update-accepted", rawSessionFrameRate: 0, actualSessionFrameRate: null, supportedFrameRates: [72, 90], layerKind: "XRProjectionLayer", layerWidth: 3360, layerHeight: 1760, viewports: [[0, 0, 1680, 1760], [1680, 0, 1680, 1760]], foveationRequested: 1, foveationReadback: 1, framebufferScaleRequested: 1, contextAttributes: { antialias: true }, configuredSamples: 4, boundFramebufferSamples: 4, enabledFeatures: ["local-floor", "viewer"], availabilityMask: ["actualSessionFrameRate"] };
const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function releaseFixture(): Stage1Release {
  return { schema: "quest-stage1-release.v1", releaseId: "prospective-test-release", identity: { bundleSha256: hash, protocolSha256: hash, sceneManifestSha256: hash }, profile: structuredClone(profile), emptyBaseline: { geometries: 0, textures: 0, programs: 0 }, audioConfigSha256: "b".repeat(64), workletSha256: "c".repeat(64), effectiveAudio: { sampleRate: 48000, trackSettings: { sampleRate: 48000, channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false } }, slots: ["off", "duplex", "duplex", "off", "off", "duplex"].map((mode, i) => ({ pair: Math.floor(i / 2) + 1, position: i % 2 + 1, mode, nonce: `test-only-slot-${i}-unique-nonce` })) as Stage1Release["slots"] };
}
function xrFixture(nonce: string, release: Stage1Release): Stage0Record {
  const r = createRecord({ ...release.identity, nonce, protocol: {}, foveationRequested: 1, rendererVersion: "0.184.0", sourceFiles: {} }, "cohort").record;
  Object.assign(r, { releaseId: release.releaseId, status: "completed", phase: "completed", profile: structuredClone(profile), requestedAt: 1990, admittedAt: 2000, watchdogDeadline: 92000, warmupStart: 3000, sampleStart: 13000, sampleEnd: 73000, endedAt: 74700 });
  const row = (receipt: number, phase: number): Stage0Frame => ({ receipt, xrTimestamp: receipt + 5, phase, updateMs: .1, submissionMs: .2, collectorMs: .1, observedBodyMs: .5, poseValid: true, viewCount: 2, presenting: true, visible: true, contextLost: false, renderCalls: phase === 0 || phase === 3 ? 0 : 16, triangles: phase === 0 || phase === 3 ? 0 : 92, programs: phase === 0 || phase === 3 ? 0 : 1, geometries: phase === 0 || phase === 3 ? 0 : 3, textures: 0, stateFrame: 0, head: [0, 1.6, 0, 0, 0, 0, 1], viewMatrices: [...matrix, ...matrix, ...matrix, ...matrix] });
  r.frames = [...Array.from({ length: 60 }, (_, i) => row(2010 + i * 1000 / 90, 0)), row(3000, 1), ...Array.from({ length: 5401 }, (_, i) => row(13000 + i * 1000 / 90, 2)), ...Array.from({ length: 60 }, (_, i) => row(74000 + i * 1000 / 90, 3))]; r.frames.forEach((f, i) => { f.stateFrame = i + 1; }); r.storage.retainedFrames = r.frames.length;
  r.resources = { emptyBefore: { ...release.emptyBaseline }, roomWarm: { geometries: 3, textures: 0, programs: 1 }, emptyAfter: { ...release.emptyBaseline }, ownerBefore: 8, ownerAfter: 0 };
  const proof = { at: 73500, source: "active-XR-resolved-render-target-untimed", xrTimestamp: 73500, viewport: [0, 0, 1680, 1760], nonBackgroundPixels: 5000, testedPixels: 57600, image: "data:image/png;base64,fixture", reason: null };
  r.proofs = { preview: { ...proof, at: 2999 }, afterSample: proof }; r.cleanup = { sessionEnded: true, rendererDisposed: true, workloadListeners: 0, workloadTimers: 0, controlListeners: 0, controlTimers: 0, animationCallbacks: 0, queries: 0, layerStable: true, roomResourcesDisposed: true }; return r;
}
function counter(start: number, end: number, peak: number): AudioCounters {
  const frames = end - start;
  return { frameStart: start, frameEnd: end, sampleRate: 48000, blocks: frames / 128, frames, channelFrames: frames, finiteSamples: frames, nonfiniteSamples: 0, nonzeroSamples: frames, sumSquares: frames * peak ** 2, peak, clipSamples: 0, missingInputBlocks: 0, frameDiscontinuities: 0, quantumMin: 128, quantumMax: 128, sampleRateChanges: 0, zeroOutputNonzeroSamples: 0 };
}
function audioNode(peak: number): AudioNodeRecord {
  const windows: AudioHealthWindow[] = [];
  const phases = [{ phase: "prepared", end: 48000 }, { phase: "warmup", end: 528000 }, { phase: "sample", end: 3408000 }, { phase: "ended", end: 3504000 }] as const;
  let start = 0;
  for (const { phase, end } of phases) while (start < end) {
    const finish = Math.min(end, start + 24064), row = counter(start, finish, peak);
    windows.push({ ...row, sequence: windows.length, phase, partial: row.frames < 24000 }); start = finish;
  }
  return { ...counter(0, 3504000, peak), windows, finalReceived: true, firstWorkReceivedMs: 210 };
}
function audioFixture(nonce: string, release: Stage1Release): DuplexAudioRecord {
  const zero = { tracks: 0, contexts: 0, nodes: 0, ports: 0, oscillators: 0 }, created = { tracks: 1, contexts: 1, nodes: 5, ports: 2, oscillators: 1 };
  const latch = (frame: number, peak: number) => ({ frame, counters: counter(0, frame, peak) });
  return { schema: "quest-stage1-duplex-audio.v1", source: { runtime: "actual-browser-webaudio", input: "actual-microphone", output: "generated-sine", physicalOutputVerified: false, runNonce: nonce, timeOriginMs: 1234567890000, workletUrl: "https://test.invalid/duplex-worklet.js", workletSha256: release.workletSha256, expectedWorkletSha256: release.workletSha256, configSha256: release.audioConfigSha256 }, config: { ...DUPLEX_AUDIO_CONFIG }, ownership: { factoryInvoked: true, created, remaining: { ...zero } }, actual: { sampleRate: 48000, observedAtMs: 74801, observationMeaning: "latest-pre-stop-state", trackSettings: { ...release.effectiveAudio.trackSettings }, trackConstraints: { sampleRate: 48000 }, trackLabel: "Fixture scalar evidence only", trackLive: true, trackEnabled: true, trackMuted: false, contextState: "running" }, preparation: { startedMs: 100, captureGrantedMs: 150, contextRunningMs: 160, bootstrapStartedMs: 120, bootstrapDisconnectedMs: 180, graphActivatedMs: 200, readyMs: 900, inputReadyAck: latch(128, .01), outputReadyAck: latch(128, .002) }, timing: { contextCreatedMs: 100, stopRequestedMs: 74800, stoppedMs: 74900 }, processorErrors: 0, marks: [3000, 13000, 73000].map((xrReceiptMs, i) => ({ label: ["warmup-start", "sample-start", "sample-end"][i]!, xrReceiptMs, sentMs: xrReceiptMs + 1, receivedMs: xrReceiptMs + 10, input: latch([48000, 528000, 3408000][i]!, .01), output: latch([48000, 528000, 3408000][i]!, .002) })) as DuplexAudioRecord["marks"], input: audioNode(.01), output: audioNode(.002), queue: { highWater: 1, coalesced: 0, dropped: 0, rejected: 0, storageOverflow: 0, maximumPayloadBytes: 5632 }, events: [{ atMs: 900, type: "media-ready", detail: "scalar fixture; no hardware evidence" }, { atMs: 74800, type: "stop-requested", detail: "XR closed" }, { atMs: 74900, type: "stopped", detail: "stopped" }], latency: { baseLatencySeconds: null, outputLatencySeconds: null, physicalRttMs: null, outputTimestamps: [] }, memory: { ownedTypedBytes: 360448, capBytes: 524288, maximumKnownPayloadBytes: 5632, rawPcmRetainedBytes: 0, totalHeapMeasured: false }, cleanup: { stopAckReceived: true, tracksStopped: true, portsClosed: true, nodesDisconnected: true, contextClosed: true, urlsRevoked: true, remaining: { tracks: 0, ports: 0, nodes: 0, contexts: 0, listeners: 0, timers: 0, pendingMarks: 0 } }, outcome: "stopped", reason: "XR closed", windowScope: "prepared-audio-through-post-XR-stop; broader-than-XR-window" };
}
function recordFixture(index = 1, release = releaseFixture()): Stage1Record {
  const slot = release.slots[index]!, xr = xrFixture(slot.nonce, release), audio = slot.mode === "duplex" ? audioFixture(slot.nonce, release) : null;
  return { schema: "quest-stage1-record.v1", mode: slot.mode, slot: { pair: slot.pair, position: slot.position, nonce: slot.nonce }, pageTimeOriginMs: 1234567890000, xr, audio, audioOwnership: audio ? structuredClone(audio.ownership) : { factoryInvoked: false, created: { tracks: 0, contexts: 0, nodes: 0, ports: 0, oscillators: 0 }, remaining: { tracks: 0, contexts: 0, nodes: 0, ports: 0, oscillators: 0 } } };
}

const priorScalarRecord = recordFixture;
const priorScalarRelease = releaseFixture;

/** Scalar-only test construction; no old record is relabeled or admitted by a runtime adapter. */
function witnessedReleaseFixture(): WitnessedStage1Release {
  const prior = priorScalarRelease();
  return { schema: "quest-stage1-witnessed-release.v1", releaseId: "witnessed-new-scalar-release", identity: { ...prior.identity, bundleSha256: "d".repeat(64), protocolSha256: WITNESSED_PROTOCOL_SHA256 }, profile: prior.profile, emptyBaseline: prior.emptyBaseline, audioConfigSha256: "b".repeat(64), workletSha256: IMMUTABLE_TARGET_WORKLET_SHA256, witnessWorkletSha256: "f".repeat(64), effectiveAudio: prior.effectiveAudio, slots: prior.slots.map((s, i) => ({ ...s, nonce: `witnessed-scalar-slot-${i}-unique` })) };
}
function witnessCounter(start: number, end: number): WitnessCounters {
  return { frameStart: start, frameEnd: end, sampleRate: 48000, blocks: (end - start) / 128, frames: end - start, quantumMin: 128, quantumMax: 128, frameDiscontinuities: 0, sampleRateChanges: 0, nonfiniteOutputSamples: 0, nonzeroOutputSamples: 0 };
}
function witnessFixture(): WitnessRecord {
  const end = 3506048, windows: WitnessRecord["windows"] = [];
  for (let start = 0; start < end;) { const finish = Math.min(end, start + 24064), witnessRow = witnessCounter(start, finish); windows.push({ ...witnessRow, sequence: windows.length, partial: witnessRow.frames < 24000 }); start = finish; }
  return { ...witnessCounter(0, end), windows, createdMs: 190, connectedMs: 200, targetConnectedMs: 240, finalReceivedMs: 74850,
    targetCreation: { input: { beforeMs: 230, afterMs: 231 }, output: { beforeMs: 232, afterMs: 233 } },
    firstEight: Array.from({ length: 8 }, (_, ordinal) => [ordinal, ordinal * 128, ordinal * 128 / 48000, 128]),
    primingReceivedMs: 225, receivedFrontierFrameStart: 896, creationBeforeMs: 229, creationAfterMs: 234, attachedSentMs: 241,
    attachSeen: { ordinal: 12, frame: 1536 }, gaps: [], finalReceived: true, firstWorkReceivedMs: 225, rejected: 0, overflow: 0, coalesced: 0, highWater: 1 };
}
function witnessedRecordFixture(index = 1, release = witnessedReleaseFixture()): WitnessedStage1Record {
  const slot = release.slots[index]; if (!slot) throw new Error("Invalid scalar slot");
  const prior = priorScalarRecord(index), xr = prior.xr;
  xr.identity = { ...release.identity, nonce: slot.nonce }; xr.releaseId = release.releaseId;
  let audio: WitnessedAudioRecord | null = null;
  if (prior.audio) {
    const { schema: _oldSchema, config: _oldConfiguration, source, ...raw } = prior.audio;
    for (const side of ["input", "output"] as const) {
      const node = raw[side]; node.frameStart += 1024; node.frameEnd += 1024; node.firstWorkReceivedMs = 250;
      for (const row of node.windows) { row.frameStart += 1024; row.frameEnd += 1024; }
      for (const mark of raw.marks) { mark[side].frame += 1024; mark[side].counters.frameStart += 1024; mark[side].counters.frameEnd += 1024; }
      const ready = raw.preparation[side === "input" ? "inputReadyAck" : "outputReadyAck"];
      if (ready) { ready.frame += 1024; ready.counters.frameStart += 1024; ready.counters.frameEnd += 1024; }
    }
    raw.preparation.bootstrapDisconnectedMs = 238;
    raw.ownership.created.nodes = 6; raw.ownership.created.ports = 3;
    audio = { ...raw, schema: "quest-stage1-witnessed-audio.v1", config: structuredClone(WITNESSED_AUDIO_CONFIG),
      source: { ...source, runNonce: slot.nonce, workletSha256: release.workletSha256, expectedWorkletSha256: release.workletSha256, configSha256: release.audioConfigSha256, witnessWorkletUrl: "https://test.invalid/witness.js", witnessWorkletSha256: release.witnessWorkletSha256, expectedWitnessWorkletSha256: release.witnessWorkletSha256 },
      preparation: { ...raw.preparation, setupStartedMs: 150, setupDeadlineMs: 10150 }, witness: witnessFixture(),
      memory: { ...raw.memory, ownedTypedBytes: WITNESSED_AUDIO_MEMORY.ownedTypedBytes, maximumKnownPayloadBytes: WITNESSED_AUDIO_MEMORY.maximumKnownPayloadBytes, ledger: { ...WITNESSED_AUDIO_MEMORY } } };
  }
  return { schema: "quest-stage1-witnessed-record.v1", mode: slot.mode, slot: { pair: slot.pair, position: slot.position, nonce: slot.nonce }, pageTimeOriginMs: prior.pageTimeOriginMs, xr, audio, audioOwnership: structuredClone(audio?.ownership ?? prior.audioOwnership) };
}
function shiftTargets(r: WitnessedStage1Record, offset: number) {
  const a = r.audio!;
  for (const side of ["input", "output"] as const) {
    a[side].frameStart += offset; a[side].frameEnd += offset;
    a[side].windows.forEach(row => { row.frameStart += offset; row.frameEnd += offset; });
    for (const m of a.marks) { m[side].frame += offset; m[side].counters.frameStart += offset; m[side].counters.frameEnd += offset; }
    const ready = a.preparation[side === "input" ? "inputReadyAck" : "outputReadyAck"]!;
    ready.frame += offset; ready.counters.frameStart += offset; ready.counters.frameEnd += offset;
  }
}

describe("New witnessed variant scalar grading (no browser/Quest qualification)", () => {
  it("requires the three-processor graph, complete witness lifetime, and causal frontier", () => {
    const release = witnessedReleaseFixture(), r = witnessedRecordFixture(1, release), result = gradeWitnessedRun(r, release);
    expect(result.reasons).toEqual([]); expect(result.candidatePass).toBe(true);
    expect(result.audio?.witness?.memory.knownBytes).toBe(515840);
    expect(result.audio?.witness?.frontierFrameStart).toBe(896);
  });
  it("OFF creates no audio and has the same new release", () => {
    const release = witnessedReleaseFixture(), r = witnessedRecordFixture(0, release);
    expect(gradeWitnessedRun(r, release).candidatePass).toBe(true); r.audioOwnership.created.ports = 1;
    expect(gradeWitnessedRun(r, release).candidatePass).toBe(false);
  });
  it("rejects the entire old schema instead of casting/relabeling it", () => {
    expect(() => parseWitnessedStage1Record(recordFixture())).toThrow();
    expect(gradeWitnessedRun(recordFixture(), witnessedReleaseFixture()).candidatePass).toBe(false);
  });
  it("uses the received frame START frontier without inventing a later attachment ordinal", () => {
    const release = witnessedReleaseFixture(), r = witnessedRecordFixture(1, release);
    shiftTargets(r, -128); // Target first frame equals witness's last received frame START.
    expect(gradeWitnessedRun(r, release).candidatePass).toBe(true);
    shiftTargets(r, -128);
    expect(gradeWitnessedRun(r, release).reasons).toEqual(["witness-frontier-not-before-both-targets"]);
  });
  it.each([null, {}, [], { ...witnessedRecordFixture(), schema: "quest-stage1-record.v1" }])("fails malformed/new-variant identity safely", value => {
    expect(gradeWitnessedRun(value, witnessedReleaseFixture()).candidatePass).toBe(false);
  });
  it.each(["missing-witness", "witness-hash", "old-protocol", "changed-target", "five-nodes", "two-ports", "port-leak", "missing-first-eight", "wrong-ordinal", "prime-gap", "prime-clock", "wrong-frontier", "input-before-frontier", "output-before-frontier", "constructor-before-prime", "missing-target-bracket", "prime-deadline", "reset-graph-clock", "setup-reset", "setup-origin", "attach-missing", "attach-before-target", "witness-stopped-early", "no-final", "stale-final", "overflow", "queue-drop", "fractional-blocks", "rate-change", "witness-output", "witness-nonfinite", "missing-tail", "forged-partial", "partial-tail-output", "partial-tail-counter", "memory-omit-witness", "memory-omit-payload", "memory-dimension", "memory-cap", "source-nonce", "target-clipped", "mark-after-stop"] as const)("rejects %s without removing retained evidence", kind => {
    const release = witnessedReleaseFixture(), r = witnessedRecordFixture(1, release), a = r.audio!, w = a.witness;
    const frameCount = r.xr.frames.length, bins = w.windows.length;
    if (kind === "missing-witness") delete (a as unknown as Record<string, unknown>)["witness"];
    if (kind === "witness-hash") a.source.witnessWorkletSha256 = "0".repeat(64);
    if (kind === "old-protocol") { release.identity.protocolSha256 = "a".repeat(64); r.xr.identity.protocolSha256 = release.identity.protocolSha256; }
    if (kind === "changed-target") { release.workletSha256 = "a".repeat(64); a.source.workletSha256 = release.workletSha256; a.source.expectedWorkletSha256 = release.workletSha256; }
    if (kind === "five-nodes") { a.ownership.created.nodes = 5; r.audioOwnership.created.nodes = 5; }
    if (kind === "two-ports") { a.ownership.created.ports = 2; r.audioOwnership.created.ports = 2; }
    if (kind === "port-leak") { a.ownership.remaining.ports = 1; r.audioOwnership.remaining.ports = 1; }
    if (kind === "missing-first-eight") w.firstEight.pop();
    if (kind === "wrong-ordinal") w.firstEight[7]![0] = 8;
    if (kind === "prime-gap") w.firstEight[4]![1]! += 128;
    if (kind === "prime-clock") w.firstEight[4]![2]! += 1;
    if (kind === "wrong-frontier") w.receivedFrontierFrameStart = 1024;
    if (kind === "input-before-frontier") a.input.frameStart = 0;
    if (kind === "output-before-frontier") a.output.frameStart = 0;
    if (kind === "constructor-before-prime") w.targetCreation.input!.beforeMs = 224;
    if (kind === "missing-target-bracket") w.targetCreation.output = null;
    if (kind === "prime-deadline") w.primingReceivedMs = w.createdMs! + 1000.1;
    if (kind === "reset-graph-clock") a.preparation.graphActivatedMs = w.targetConnectedMs;
    if (kind === "setup-reset") a.preparation.setupDeadlineMs! += 1000;
    if (kind === "setup-origin") a.preparation.setupStartedMs = a.preparation.contextRunningMs;
    if (kind === "attach-missing") w.attachSeen = null;
    if (kind === "attach-before-target") w.attachedSentMs = w.creationBeforeMs! - 1;
    if (kind === "witness-stopped-early") w.frameEnd = a.input.frameEnd - 128;
    if (kind === "no-final") w.finalReceived = false;
    if (kind === "stale-final") w.finalReceivedMs = a.timing.stopRequestedMs! - 1;
    if (kind === "overflow") w.overflow = 1;
    if (kind === "queue-drop") a.queue.dropped = 1;
    if (kind === "fractional-blocks") w.windows[0]!.blocks += .5;
    if (kind === "rate-change") w.windows[0]!.sampleRateChanges = 1;
    if (kind === "witness-output") w.windows[0]!.nonzeroOutputSamples = 1;
    if (kind === "witness-nonfinite") w.windows[0]!.nonfiniteOutputSamples = 1;
    if (kind === "missing-tail") w.windows.pop();
    if (kind === "forged-partial") w.windows[0]!.partial = true;
    if (kind === "partial-tail-output") w.windows.at(-1)!.nonzeroOutputSamples = 1;
    if (kind === "partial-tail-counter") w.windows.at(-1)!.frames--;
    if (kind === "memory-omit-witness") a.memory.ownedTypedBytes = 409600;
    if (kind === "memory-omit-payload") a.memory.maximumKnownPayloadBytes = 0;
    if (kind === "memory-dimension") a.memory.ledger["witnessMainAndWorkletStores"] = 1;
    if (kind === "memory-cap") a.memory.capBytes = 600000;
    if (kind === "source-nonce") a.source.runNonce = "earlier-failed-campaign";
    if (kind === "target-clipped") a.input.windows[0]!.clipSamples = 1;
    if (kind === "mark-after-stop") { a.marks[2]!.sentMs = a.timing.stopRequestedMs! + 1; a.marks[2]!.receivedMs = a.marks[2]!.sentMs + 1; }
    expect(gradeWitnessedRun(r, release).candidatePass).toBe(false);
    expect(r.xr.frames.length).toBe(frameCount); expect(w.windows.length).toBe(kind === "missing-tail" ? bins - 1 : bins);
  });
  it("does not waive a complete zero microphone bin merely because witness is healthy", () => {
    const release = witnessedReleaseFixture(), r = witnessedRecordFixture(1, release), a = r.audio!, row = a.input.windows.find(v => v.phase === "sample" && !v.partial)!;
    a.input.nonzeroSamples -= row.nonzeroSamples; a.input.sumSquares -= row.sumSquares;
    a.marks[2]!.input.counters.nonzeroSamples -= row.nonzeroSamples; a.marks[2]!.input.counters.sumSquares -= row.sumSquares;
    row.nonzeroSamples = 0; row.sumSquares = 0; row.peak = 0;
    expect(gradeWitnessedRun(r, release).reasons).toContain("input-complete-bin-no-observed-activity");
  });
  it("retains witness gaps as failures even when all reported totals agree", () => {
    const release = witnessedReleaseFixture(), r = witnessedRecordFixture(1, release), w = r.audio!.witness;
    w.frameDiscontinuities = 1; w.windows[1]!.frameDiscontinuities = 1;
    w.gaps.push({ expected: 24192, actual: 24320, quantum: 128, ordinal: 189 });
    expect(gradeWitnessedRun(r, release).reasons).toContain("witness-whole-lifetime-software-continuity-or-zero-output");
  });
});

describe("Witnessed prospective matched cohort", () => {
  it("requires six new exact ordered slots and unchanged separate mode gates", () => {
    const release = witnessedReleaseFixture(), records = release.slots.map((_, i) => witnessedRecordFixture(i, release));
    const result = gradeWitnessedCohort(records, release);
    expect(result.reasons).toEqual([]); expect(result.candidatePass).toBe(true);
    expect(result.modes.off?.runs.length).toBe(3); expect(result.modes.duplex?.runs.length).toBe(3);
    expect(gradeWitnessedCohort(records.slice(0, 2), release).candidatePass).toBe(false);
    [records[0], records[1]] = [records[1]!, records[0]!];
    expect(gradeWitnessedCohort(records, release).candidatePass).toBe(false);
  });
  it("does not rescue one failed target/witness with other runs or fit a new CPU budget", () => {
    const release = witnessedReleaseFixture(), records = release.slots.map((_, i) => witnessedRecordFixture(i, release));
    for (const r of records.filter(value => value.mode === "duplex")) r.xr.frames.forEach(row => { row.updateMs += 5; });
    expect(gradeWitnessedCohort(records, release).candidatePass).toBe(true);
    records[2]!.audio!.witness.overflow = 1;
    expect(gradeWitnessedCohort(records, release).candidatePass).toBe(false);
  });
});