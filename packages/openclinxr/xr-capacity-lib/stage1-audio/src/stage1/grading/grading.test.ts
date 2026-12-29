import { describe, expect, it } from "vitest";
import { DUPLEX_AUDIO_CONFIG } from "@xr-capacity-lib/stage1-audio";
import type { AudioCounters, AudioHealthWindow, AudioNodeRecord, DuplexAudioRecord, Stage1Record, Stage1Release } from "@xr-capacity-lib/stage1-audio";
import { createRecord } from "@xr-capacity-lib/stage0";
import type { Stage0Frame, Stage0Profile, Stage0Record } from "@xr-capacity-lib/stage0";
import { normalizeAudioSettings } from "@xr-capacity-lib/stage1-audio";
import { gradeStage1Run } from "@xr-capacity-lib/stage1-audio";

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

describe("Stage1 pure scalar fixtures (no browser or hardware qualification)", () => {
  it("composes unchanged Stage0 policy with full causally broader audio proof", () => {
    const release = releaseFixture(), r = recordFixture(1, release), g = gradeStage1Run(r, release);
    expect(g.reasons).toEqual([]); expect(g.candidatePass).toBe(true);
    expect(g.audio!.inputMarkedDurationMs).toBe(60000);
    expect(g.audio!.scope).toContain("broader-than-XR-window");
    expect(r.xr.frames).toHaveLength(5522);
  });
  it("treats OFF audio as not applicable and verifies no factory/resource creation", () => {
    const release = releaseFixture(), r = recordFixture(0, release);
    expect(gradeStage1Run(r, release).candidatePass).toBe(true);
    expect(gradeStage1Run(r, release).audio!.scope).toBe("not-applicable");
    r.audioOwnership.created.contexts = 1;
    expect(gradeStage1Run(r, release).reasons).toContain("off-created-or-reused-audio");
    r.audioOwnership.created.contexts = 0; r.audio = recordFixture().audio;
    expect(gradeStage1Run(r, release).candidatePass).toBe(false);
  });
  it.each(["source", "old-slot", "nonce", "origin", "worklet", "config", "effective", "synthetic", "muted", "suspended", "queue", "storage", "pcm", "cleanup", "oscillator", "missing-mark", "late-mark", "mark-before-row", "short-marked-window", "stop-before-XR-close", "context-budget", "graph-budget", "drain-budget", "late-ready", "fractional-count", "channel-count", "rate-change", "software-gap", "clipped-partial", "invalid-partial", "nonzero-zero-energy", "nonzero-over-finite", "wrong-output", "missing-final", "event-order", "track-event"] as const)("rejects %s without repairing retained evidence", kind => {
    const release = releaseFixture(), r = recordFixture(1, release), a = r.audio!, rows = r.xr.frames.length, windows = a.input.windows.length;
    if (kind === "source") r.xr.identity.bundleSha256 = "d".repeat(64);
    if (kind === "old-slot") r.slot.position = 2 === r.slot.position ? 1 : 2;
    if (kind === "nonce") a.source.runNonce = "old-session";
    if (kind === "origin") a.source.timeOriginMs++;
    if (kind === "worklet") a.source.workletSha256 = "d".repeat(64);
    if (kind === "config") a.source.configSha256 = "d".repeat(64);
    if (kind === "effective") a.actual.trackSettings!.echoCancellation = true;
    if (kind === "synthetic") a.source.input = "synthetic-host";
    if (kind === "muted") a.actual.trackMuted = true;
    if (kind === "suspended") a.actual.contextState = "suspended";
    if (kind === "queue") a.queue.dropped = 1;
    if (kind === "storage") a.memory.ownedTypedBytes = 524289;
    if (kind === "pcm") (a.memory as { rawPcmRetainedBytes: number }).rawPcmRetainedBytes = 128;
    if (kind === "cleanup") a.cleanup.remaining.pendingMarks = 1;
    if (kind === "oscillator") r.audioOwnership.remaining.oscillators = 1;
    if (kind === "missing-mark") a.marks.pop();
    if (kind === "late-mark") a.marks[1]!.receivedMs = a.marks[1]!.sentMs + 1000.001;
    if (kind === "mark-before-row") a.marks[1]!.sentMs = r.xr.sampleStart! - 1;
    if (kind === "short-marked-window") a.marks[2]!.input.frame -= 48001;
    if (kind === "stop-before-XR-close") a.timing.stopRequestedMs = r.xr.endedAt! - 1;
    if (kind === "context-budget") a.timing.stoppedMs = a.timing.contextCreatedMs + 180001;
    if (kind === "graph-budget") a.timing.stoppedMs = a.preparation.graphActivatedMs! + 150001;
    if (kind === "drain-budget") a.timing.stoppedMs = a.timing.stopRequestedMs! + 5000.001;
    if (kind === "late-ready") a.preparation.readyMs = r.xr.requestedAt! + 1;
    if (kind === "fractional-count") a.input.windows[0]!.blocks += .5;
    if (kind === "channel-count") a.input.windows[0]!.channelFrames++;
    if (kind === "rate-change") a.input.windows[0]!.sampleRateChanges++;
    if (kind === "software-gap") a.input.windows[0]!.frameDiscontinuities++;
    if (kind === "clipped-partial") a.input.windows.find(w => w.partial)!.clipSamples++;
    if (kind === "invalid-partial") a.input.windows.find(w => w.partial)!.nonfiniteSamples++;
    if (kind === "nonzero-zero-energy") a.input.windows[0]!.sumSquares = 0;
    if (kind === "nonzero-over-finite") a.input.windows[0]!.nonzeroSamples = a.input.windows[0]!.finiteSamples + 1;
    if (kind === "wrong-output") a.output.windows[0]!.peak = .02;
    if (kind === "missing-final") a.output.finalReceived = false;
    if (kind === "event-order") a.events[1]!.atMs = 1;
    if (kind === "track-event") a.events.splice(1, 0, { atMs: 40000, type: "track-mute", detail: "true" });
    expect(gradeStage1Run(r, release).candidatePass).toBe(false);
    expect(r.xr.frames).toHaveLength(rows); expect(a.input.windows).toHaveLength(windows);
  });
  it("rejects initial activity followed by zero complete sample bins even with consistent totals", () => {
    const release = releaseFixture(), r = recordFixture(1, release), a = r.audio!;
    const row = a.input.windows.find(w => w.phase === "sample" && !w.partial)!;
    a.input.nonzeroSamples -= row.nonzeroSamples; a.input.sumSquares -= row.sumSquares;
    for (const mark of [a.marks[2]!]) { mark.input.counters.nonzeroSamples -= row.nonzeroSamples; mark.input.counters.sumSquares -= row.sumSquares; }
    row.nonzeroSamples = 0; row.sumSquares = 0; row.peak = 0;
    expect(gradeStage1Run(r, release).reasons).toContain("input-complete-bin-no-observed-activity");
    row.partial = true;
    expect(gradeStage1Run(r, release).reasons).toContain("input-bin-accounting-or-partial-bound");
  });
  it("does not credit stale or swapped phase cumulative counters", () => {
    const release = releaseFixture(), r = recordFixture(1, release);
    r.audio!.marks[2]!.input.counters.sumSquares++;
    expect(gradeStage1Run(r, release).reasons).toContain("input-phase-latch-bin-recount");
  });
  it("retains coalescing as telemetry and separates API estimates from physical latency", () => {
    const release = releaseFixture(), r = recordFixture(1, release);
    r.audio!.queue.coalesced = 40; r.audio!.latency.baseLatencySeconds = .02; r.audio!.latency.outputLatencySeconds = .03;
    expect(gradeStage1Run(r, release).candidatePass).toBe(true);
    (r.audio!.latency as { physicalRttMs: number | null }).physicalRttMs = 10;
    expect(gradeStage1Run(r, release).candidatePass).toBe(false);
  });
  it("normalizes only volatile route IDs and retains effective numeric/processing fields", () => {
    const release = releaseFixture(), r = recordFixture(1, release);
    Object.assign(r.audio!.actual.trackSettings!, { deviceId: "new-private-token", groupId: "new-group" });
    expect(gradeStage1Run(r, release).candidatePass).toBe(true);
    expect(normalizeAudioSettings({ deviceId: "x", groupId: "y", sampleRate: 44100 })).toEqual({ sampleRate: 44100 });
    r.audio!.actual.trackSettings!.sampleRate = 44100;
    expect(gradeStage1Run(r, release).candidatePass).toBe(false);
  });
  it.each([null, {}, [], { schema: "quest-stage1-record.v1" }, { ...recordFixture(), pageTimeOriginMs: NaN }])("fails malformed record safely", value => {
    expect(gradeStage1Run(value, releaseFixture()).valid).toBe(false); expect(gradeStage1Run(value, releaseFixture()).candidatePass).toBe(false);
  });
  it("does not allow coercible booleans into unchanged truthiness-based Stage0 checks", () => {
    const r = recordFixture(); (r.xr.frames[100] as unknown as { presenting: string }).presenting = "true";
    expect(gradeStage1Run(r, releaseFixture()).candidatePass).toBe(false);
  });
  it.each(["empty-windows", "missing-queue", "raw-pcm-field", "forged-clip-count", "sample-rate-jump", "missing-clock", "all-partial"] as const)("rejects %s evidence corruption", kind => {
    const release = releaseFixture(), r = recordFixture(1, release), a = r.audio!;
    if (kind === "empty-windows") a.input.windows = [];
    if (kind === "missing-queue") delete (a as unknown as Record<string, unknown>)["queue"];
    if (kind === "raw-pcm-field") (a as unknown as Record<string, unknown>)["rawPcm"] = [0, .1];
    if (kind === "forged-clip-count") a.input.windows[0]!.peak = 1;
    if (kind === "sample-rate-jump") a.input.windows[10]!.sampleRate = 44100;
    if (kind === "missing-clock") delete (r as unknown as Record<string, unknown>)["pageTimeOriginMs"];
    if (kind === "all-partial") a.input.windows.forEach(w => { w.partial = true; });
    expect(gradeStage1Run(r, release).candidatePass).toBe(false);
  });
  it.each([null, {}, { ...releaseFixture(), slots: null }, { ...releaseFixture(), profile: null }])("rejects malformed release without throwing", value => {
    const release = value as unknown as ReturnType<typeof releaseFixture>;
    expect(gradeStage1Run(recordFixture(), release).candidatePass).toBe(false);
  });
  it.each(["permission-deadline", "resume-deadline", "stale-state", "processor-error", "fake-label", "no-created-graph"] as const)("rejects %s setup/ownership evidence", kind => {
    const release = releaseFixture(), r = recordFixture(1, release), a = r.audio!;
    if (kind === "permission-deadline") a.preparation.captureGrantedMs = a.preparation.startedMs + 30001;
    if (kind === "resume-deadline") a.preparation.contextRunningMs = a.preparation.startedMs + 30001;
    if (kind === "stale-state") a.actual.observedAtMs = a.preparation.readyMs;
    if (kind === "processor-error") a.processorErrors = 1;
    if (kind === "fake-label") a.actual.trackLabel = "Fake Audio Input";
    if (kind === "no-created-graph") { a.ownership.created.contexts = 0; r.audioOwnership.created.contexts = 0; }
    expect(gradeStage1Run(r, release).candidatePass).toBe(false);
  });
  it("permits controlled construction suspension only before readiness", () => {
    const release = releaseFixture(), r = recordFixture(1, release);
    r.audio!.events.unshift({ atMs: 180, type: "context-state", detail: "suspended" });
    expect(gradeStage1Run(r, release).candidatePass).toBe(true);
    r.audio!.events.splice(2, 0, { atMs: 50000, type: "context-state", detail: "suspended" });
    expect(gradeStage1Run(r, release).candidatePass).toBe(false);
  });
  it("uses the inclusive predeclared ACK deadline", () => {
    const release = releaseFixture(), r = recordFixture(1, release);
    r.audio!.marks.forEach(m => { m.receivedMs = m.sentMs + 1000; });
    expect(gradeStage1Run(r, release).candidatePass).toBe(true);
  });
  it("rejects phase ACKs dispatched after stop even if XR labels/counters match", () => {
    const release = releaseFixture(), r = recordFixture(1, release), mark = r.audio!.marks[2]!;
    mark.sentMs = r.audio!.timing.stopRequestedMs! + 1; mark.receivedMs = mark.sentMs + 1;
    expect(gradeStage1Run(r, release).reasons).toEqual(["audio-mark-causal-or-ACK-deadline"]);
  });
  it("requires retained nonzero quiet-ready counters, not a zero first quantum", () => {
    const release = releaseFixture(), r = recordFixture(1, release), c = r.audio!.preparation.inputReadyAck!.counters;
    c.nonzeroSamples = 0; c.peak = 0; c.sumSquares = 0;
    expect(gradeStage1Run(r, release).reasons).toEqual(["input-first-work-or-ready-evidence"]);
  });
  it("rejects internally consistent audio frame spans beyond the declared graph lifetime", () => {
    const release = releaseFixture(), r = recordFixture(1, release), n = r.audio!.input;
    n.windows = n.windows.filter(w => w.phase !== "ended");
    let start = n.windows.at(-1)!.frameEnd; const end = n.sampleRate * 151;
    const template = { ...n.windows.find(w => !w.partial)! };
    while (start < end) {
      const finish = Math.min(end, start + 24064), frames = finish - start;
      n.windows.push({ ...template, sequence: n.windows.length, phase: "ended", partial: frames < 24000, frameStart: start, frameEnd: finish, frames, channelFrames: frames, finiteSamples: frames, nonzeroSamples: frames, blocks: frames / 128, sumSquares: frames * .01 ** 2 });
      start = finish;
    }
    Object.assign(n, { frameEnd: end, frames: end, channelFrames: end, finiteSamples: end, nonzeroSamples: end, blocks: end / 128, sumSquares: end * .01 ** 2 });
    expect(gradeStage1Run(r, release).reasons).toEqual(["input-frame-lifetime-bound"]);
  });
  it.each(["missing", "late-connect", "late-disconnect", "wrong-construction"] as const)("rejects %s bootstrap source/configuration evidence", kind => {
    const release = releaseFixture(), r = recordFixture(1, release), a = r.audio!;
    if (kind === "missing") a.preparation.bootstrapDisconnectedMs = null;
    if (kind === "late-connect") a.preparation.bootstrapStartedMs = a.preparation.captureGrantedMs! + 1;
    if (kind === "late-disconnect") a.preparation.bootstrapDisconnectedMs = a.preparation.graphActivatedMs! + 1;
    if (kind === "wrong-construction") (a.config as { construction: string }).construction = "unrecorded-construction";
    expect(gradeStage1Run(r, release).candidatePass).toBe(false);
  });
});
