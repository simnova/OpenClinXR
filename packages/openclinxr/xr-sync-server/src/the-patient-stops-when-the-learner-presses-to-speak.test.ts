import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clinicKneePainScenario } from "@openclinxr/scenario-fixtures";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { scenarioDialogueSeedBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import { connect, type EncounterSnapshot, type SyncConnection } from "@openclinxr/xr-sync-client";
import { replayConversationTrace } from "@openclinxr/xr-sync-server/conversation-replay";
import { type EncounterSyncEvidence, startEncounterSyncFromUrl } from "@openclinxr/xr-sync-client/headset";
import { afterEach, describe, expect, it } from "vitest";
import { createEncounterServer, type EncounterServer } from "@openclinxr/xr-sync-server";

// The learner presses hold-to-speak while the patient is speaking in a synced
// room: this headset's voice stops at the press, the other headset stops on
// the server's interruption, a late synthesized chunk never reaches the
// sink, the server record holds the cut second and the estimated words said,
// and the patient's next answer is the authored answer to what the learner
// then said (never a continuation of the unheard remainder).

const TIMING = { doorwaySeconds: 1, encounterSeconds: 60, noteSeconds: 1, breakAfterStationOrders: [] };
const neverFires = <T extends { eventSchedule: Array<{ atSecond: number }> }>(scenario: T): T => ({
  ...scenario,
  status: "approved",
  eventSchedule: scenario.eventSchedule.map((entry) => ({ ...entry, atSecond: TIMING.encounterSeconds })),
});
const CHEST = neverFires(edChestPainScenario);
const KNEE = neverFires(clinicKneePainScenario);
const chestBank = scenarioDialogueSeedBank.find((entry) => entry.scenarioId === CHEST.scenarioId);
const onsetSeed = chestBank?.seeds.find((seed) => seed.seedId === "patient_onset_history");
if (!onsetSeed) throw new Error("fixture seed patient_onset_history missing");
const PATIENT = CHEST.actors.find((actor) => actor.actorId === onsetSeed.actorId);
if (!PATIENT) throw new Error("fixture patient actor missing");
const SEED_LINE = onsetSeed.caption ?? onsetSeed.spokenText ?? "";
const OPENING_LINE = PATIENT.openingUtterance ?? "";
const LEARNER_TEXT = "Tell me, when did the chest pressure start?";

function blueprint(): Record<string, unknown> {
  return {
    blueprintId: "bp-interrupt-press",
    title: "Fixture two-station form",
    stationSlots: [
      { slotId: "slot-a", order: 1, label: "Fixture label A", requiredEnvironmentIds: [], requiredTraceTags: [] },
      { slotId: "slot-b", order: 2, label: "Fixture label B", requiredEnvironmentIds: [], requiredTraceTags: [] },
    ],
    timing: TIMING,
    requiredTraceTags: [],
    requiredSafetyCriticalTraceTags: [],
  };
}

const servers: EncounterServer[] = [];
const leavers: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (leavers.length > 0) await leavers.pop()?.().catch(() => undefined);
  while (servers.length > 0) await servers.pop()?.close().catch(() => undefined);
});

async function waitFor(condition: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (condition()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Handler = (event: { preventDefault?: () => void }) => void;
class FakeElement {
  id = ""; value = ""; textContent: string | null = ""; type = ""; placeholder = ""; disabled = false; hidden = false;
  children: FakeElement[] = [];
  handlers = new Map<string, Handler[]>();
  constructor(readonly tag: string) {}
  appendChild(child: FakeElement): FakeElement { this.children.push(child); return child; }
  addEventListener(type: string, fn: Handler): void { this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]); }
  fire(type: string): void { for (const fn of this.handlers.get(type) ?? []) fn({ preventDefault: () => undefined }); }
  find(id: string): FakeElement | undefined { return this.id === id ? this : this.children.map((child) => child.find(id)).find((found) => found !== undefined); }
}

interface RigSlot {
  activeSpeech?: { text: string; startedAtMs: number; durationMs: number; phonemeSequence: string[] } | undefined;
  mediaPositionSeconds?: () => number | null;
}

function makeRig() {
  const slot: RigSlot = {};
  const parent = new FakeElement("div");
  const published: EncounterSyncEvidence[] = [];
  const played: Array<[string, string]> = [];
  const presses: string[] = [];
  const interrupted: string[] = [];
  const requests: string[] = [];
  let cancels = 0;
  let resets = 0;
  let pushes = 0;
  let synths = 0;
  let lateChunk: ((samples: Float32Array) => void) | undefined;
  let releaseFirst: ((value: { audioSeconds: number; computeMs: number }) => void) | undefined;
  const chunk = () => Float32Array.from({ length: 4800 }, (_, i) => 0.3 * Math.sin(i / 8));
  const engine = {
    cancel: () => { cancels += 1; releaseFirst?.({ audioSeconds: 0, computeMs: 0 }); },
    synthesize: (text: string, _voice: string, onChunk: (samples: Float32Array) => void) => {
      synths += 1;
      requests.push(text);
      if (synths === 1) {
        lateChunk = onChunk;
        onChunk(chunk());
        return new Promise<{ audioSeconds: number; computeMs: number }>((resolve) => { releaseFirst = resolve; });
      }
      onChunk(chunk());
      return Promise.resolve({ audioSeconds: 0.2, computeMs: 4 });
    },
  };
  const sink = {
    reset: () => { resets += 1; },
    push: () => { pushes += 1; },
    end: () => undefined,
    onStart: () => undefined,
    onFinish: () => undefined,
    positionSeconds: () => 0,
    peakAmplitude: () => 0.3,
  };
  const recorder = {
    start: async () => undefined,
    stop: async () => ({ chunks: [new Float32Array(48000)], sampleRate: 48000 }),
  };
  return {
    slot, parent, published, played, presses, interrupted, requests,
    cancels: () => cancels, resets: () => resets, pushes: () => pushes, synths: () => synths,
    late: (samples: Float32Array) => lateChunk?.(samples), chunk,
    engine, sink, recorder,
  };
}
type Rig = ReturnType<typeof makeRig>;

async function joinClient(url: string, rig: Rig) {
  const handle = await startEncounterSyncFromUrl({
    search: `?encounterSync=${url}`,
    actorIds: () => CHEST.actors.map((actor) => actor.actorId),
    register: (payload: Record<string, unknown>) => {
      const plan = payload["actorTurnPlan"] as { spokenText: string; dialogueEmotionTo: string };
      return { caption: plan.spokenText, faceEmotion: plan.dialogueEmotionTo };
    },
    play: (actorId: string, caption: string) => {
      rig.played.push([actorId, caption]);
      rig.slot.activeSpeech = { text: "x", startedAtMs: 0, durationMs: 100, phonemeSequence: ["AA"] };
    },
    onLearnerSpeechStart: () => { rig.presses.push("press"); rig.slot.activeSpeech = undefined; },
    onActorTurnInterrupted: (actorId: string) => { rig.interrupted.push(actorId); rig.slot.activeSpeech = undefined; },
    publish: (evidence: EncounterSyncEvidence) => { rig.published.push(evidence); },
    nowMs: () => Date.now(),
    utteranceBox: { doc: { createElement: (tag: string) => new FakeElement(tag) }, parent: rig.parent },
    speech: { recorder: rig.recorder },
    voice: { assetBase: "/mesm-tts/", slotFor: () => rig.slot, voiceFor: () => undefined, engine: rig.engine, sink: rig.sink },
  } as never);
  if (handle === null) throw new Error("client failed to join the synced room");
  leavers.push(() => handle.leave());
  return handle;
}

const livePhase = (server: EncounterServer): string => (JSON.parse(server.getStateJSON()) as { phase: string }).phase;

describe("press-to-speak stops the patient in the synced room", () => {
  it("learner press stops this voice, the room stop reaches the other headset, the record holds the cut, and the next answer plays", async () => {
    const boot = createEncounterServer as (o: Record<string, unknown>) => Promise<EncounterServer>;
    const server = await boot({
      examBlueprint: blueprint(),
      scenarios: [CHEST, KNEE],
      dialogueSeeds: scenarioDialogueSeedBank,
      speechRecognizer: async () => ({ text: LEARNER_TEXT, confidence: 0.9 }),
    });
    servers.push(server);
    const rigA = makeRig();
    const rigB = makeRig();
    const handleA = await joinClient(server.url, rigA);
    await joinClient(server.url, rigB);
    await waitFor(() => livePhase(server) === "encounter", 10000, "encounter phase");

    expect(await handleA.sendIntent("select-actor", { actorId: PATIENT.actorId })).toMatchObject({ status: "ack" });
    expect(await handleA.sendIntent("utterance-start", {})).toMatchObject({ status: "ack" });
    expect(await handleA.sendIntent("utterance-end", {})).toMatchObject({ status: "ack" });
    await waitFor(() => rigA.synths() >= 1 && rigB.synths() >= 1, 10000, "opening turn synthesizing on both headsets");
    expect(rigA.slot.activeSpeech).toBeDefined();
    expect(rigB.slot.activeSpeech).toBeDefined();
    expect(rigA.requests[0]).toBe(OPENING_LINE);

    await settle(950);
    const resetsABeforePress = rigA.resets();
    const pushesABeforePress = rigA.pushes();
    rigA.parent.find("speak-button")?.fire("pointerdown");
    await settle(60);
    expect(rigA.presses).toEqual(["press"]);
    expect(rigA.cancels()).toBe(1);
    expect(rigA.resets()).toBe(resetsABeforePress + 1);
    expect(rigA.slot.activeSpeech).toBeUndefined();
    expect(rigB.cancels()).toBe(0);
    rigA.late(rigA.chunk());
    expect(rigA.pushes()).toBe(pushesABeforePress);

    rigA.parent.find("speak-button")?.fire("pointerup");
    await waitFor(() => rigB.cancels() >= 1, 10000, "other headset stops on the server interruption");
    await waitFor(() => rigA.synths() >= 2 && rigB.synths() >= 2, 10000, "next turn synthesizing on both headsets");
    await settle(60);
    expect(rigA.cancels()).toBe(1);
    expect(rigB.cancels()).toBe(1);
    expect(rigB.interrupted).toEqual([PATIENT.actorId]);
    expect(rigA.requests[1]).toBe(SEED_LINE);
    expect(rigB.requests[1]).toBe(SEED_LINE);
    const evidenceA = rigA.published[0] as EncounterSyncEvidence;
    expect(evidenceA.turns[1]).toMatchObject({ replyId: `${PATIENT.actorId}:seed:patient_onset_history`, spoken: true });
    expect(evidenceA.turns[1]?.planCaption).toBe(`${PATIENT.displayName}: ${SEED_LINE}`);
    expect(rigB.played[1]).toEqual([PATIENT.actorId, `${PATIENT.displayName}: ${SEED_LINE}`]);

    const turns = server.getProbeStats().turns;
    const cut = turns[0];
    expect(cut).toMatchObject({ turnId: 1, actorId: PATIENT.actorId, end: "interrupted", spokenTextIsEstimate: true });
    expect(cut?.speakingMs).toBeGreaterThanOrEqual(900);
    expect(cut?.speakingMs).toBeLessThan(2000);
    expect(typeof cut?.interruptedAtMs).toBe("number");
    const estimate = cut?.spokenTextEstimate ?? "";
    expect(estimate.length).toBeGreaterThan(0);
    expect(OPENING_LINE.startsWith(estimate)).toBe(true);
    expect(estimate).not.toBe(OPENING_LINE);
    expect(estimate.split(" ").length).toBeGreaterThanOrEqual(3);
    expect(turns[1]).toMatchObject({ actorId: PATIENT.actorId, replyId: `${PATIENT.actorId}:seed:patient_onset_history` });

    const trace = server.getConversationTrace();
    expect(trace.turns[0]).toMatchObject({ turnId: 1, end: "interrupted", interruptedAfterMs: cut?.speakingMs });
    const replayed = replayConversationTrace(trace as never);
    expect(replayed.turns[0]?.interruptedAfterMs).toBe(cut?.speakingMs);
    expect(JSON.stringify(trace)).not.toContain(OPENING_LINE);

    const line = `Interrupted by the learner after ${Math.round((cut?.speakingMs ?? 0) / 1000)} s`;
    expect(rigA.parent.find("room-turn-interruption")?.textContent).toBe(line);
    expect(rigB.parent.find("room-turn-interruption")?.textContent).toBe(line);
  }, 60000);

  it("faculty replay shows the recorded interruption line and cut turn id", async () => {
    const ev = (kind: string, extra: Record<string, unknown> = {}) => ({ seq: null, kind, actorId: "", turnId: null, ...extra });
    const trace = {
      schema: "openclinxr.xr-sync.conversation-trace.v1",
      stationId: "station-1",
      scenarioId: "",
      events: [
        ev("phase-changed", { phase: "doorway" }), ev("phase-changed", { phase: "encounter" }),
        ev("select-actor", { seq: 10, actorId: "a1" }), ev("utterance-start", { seq: 11 }),
        ev("utterance-end", { seq: 12, actorId: "a1", turnId: 1 }),
        ev("utterance-start", { seq: 13, turnId: 1, interruptedAfterMs: 2400 }),
        ev("utterance-end", { seq: 14, actorId: "a1", turnId: 2 }),
        ev("turn-completed", { actorId: "a1", turnId: 2 }), ev("phase-changed", { phase: "note" }), ev("phase-changed", { phase: "closed" }),
      ],
      turns: [
        { turnId: 1, actorId: "a1", replyId: "fx-reply-a", cueId: "cue-fx-a", startSeq: 12, end: "interrupted", endSeq: 13, interruptedAfterMs: 2400 },
        { turnId: 2, actorId: "a1", replyId: "fx-reply-b", cueId: "cue-fx-b", startSeq: 14, end: "completed", endSeq: null },
      ],
      emotions: [
        { from: "neutral", to: "reassured", trigger: "learner_acknowledgement", changed: true, turnIndex: 1 },
        { from: "reassured", to: "concerned", trigger: "learner_interruption", changed: true, turnIndex: 1 },
        { from: "concerned", to: "neutral", trigger: "learner_acknowledgement", changed: true, turnIndex: 2 },
      ],
    };
    const dir = mkdtempSync(join(tmpdir(), "xr-sync-interrupt-replay-"));
    writeFileSync(join(dir, "S1fx.conversation-trace.json"), JSON.stringify(trace));
    writeFileSync(join(dir, "exam-session.review-index.json"), JSON.stringify({
      schema: "openclinxr.xr-sync.exam-session-review-index.v1", complete: true, stationCount: 1,
      stations: [{ stationId: "station-1", stationIndex: 0, traceFile: "S1fx.conversation-trace.json", phases: ["doorway", "encounter", "note", "closed"], turnCount: 2, turnEnds: ["interrupted", "completed"], observerPresent: false }],
    }));
    const boot = createEncounterServer as (o: Record<string, unknown>) => Promise<EncounterServer>;
    const server = await boot({ replayDir: dir, replayStepMs: 100 });
    servers.push(server);
    const reviewer: SyncConnection = await connect(server.url, { roomOptions: { replayStationId: "station-1" } });
    leavers.push(() => reviewer.leave());
    let last: EncounterSnapshot | null = null;
    reviewer.onState((snapshot) => { last = snapshot; });
    await waitFor(() => (last as EncounterSnapshot | null)?.replayDone === true, 15000, "replay done");
    const done = last as unknown as EncounterSnapshot;
    expect(done.lastTurnInterruption).toBe("Interrupted by the learner after 2 s");
    expect(done.lastInterruptedTurnId).toBe(1);
  }, 30000);
});
