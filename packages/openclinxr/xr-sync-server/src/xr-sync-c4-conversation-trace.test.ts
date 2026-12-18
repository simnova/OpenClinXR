import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { scenarioDialogueSeedBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import { connect, type SyncConnection } from "@openclinxr/xr-sync-client";
import { afterEach, describe, expect, it } from "vitest";
// Relative own-test binding (precedent: own-package tests bind through ./,
// never the specifier): the website MN2 recompute is the sole specifier
// consumer of the published ./conversation-replay subpath, so the entrypoint
// stays single-class (evidence) and out of the mixed-class ceiling.
import { CONVERSATION_TRACE_SCHEMA, replayConversationTrace, replayConversationTrace as replayViaPublishedSubpath } from "./conversation-trace.js";
import { createEncounterServer, type EncounterServer } from "./index.js";
import { createReplayCaptionBank as createBankViaPublishedSubpath } from "./replay-captions.js";
import { C3_REPLY_TABLE } from "./room.js";

// C4 RED (planted by root, 2026-10-30): each actor turn carries renderable
// conversation content (cueId for audio/viseme playback, an emotion
// transition resolved by @openclinxr/conversation-policy EmotionEngine), and
// the room persists a review-safe conversation trace that replays to itself.
// Contract shape (field names are the spec):
//   actors[id].cueId: string (scripted reply's cue, "" before any turn)
//   actors[id].emotion: string (existing field, now driven by the engine)
//   createEncounterServer({ traceDir }) writes <traceDir>/<roomId>.conversation-trace.json on room dispose
//   server.getConversationTrace(): ConversationTrace (live copy)
//   ConversationTrace = { schema, events, turns, emotions }
//     events: Array<{ seq: number | null, kind: "select-actor" | "utterance-start" | "utterance-end" | "turn-completed", actorId: string, turnId: number | null }>
//       ("turn-completed" is server-generated: seq null)
//     turns: Array<{ turnId, actorId, replyId, cueId, startSeq, end, endSeq }>
//     emotions: Array<{ from, to, trigger, changed, turnIndex }> (EmotionTransition shape, conversation-policy)
//   replayConversationTrace(trace) recomputes turns + emotions from trace.events alone, no clock.
// Probe emotion policy (brief-specified): baseline neutral; neutral+learner_acknowledgement->reassured;
// reassured+learner_interruption->concerned; concerned+learner_acknowledgement->neutral.
// utterance-end emits learner_acknowledgement; an interrupting utterance-start emits learner_interruption.

interface TraceTurn {
  turnId: number;
  actorId: string;
  replyId: string;
  cueId: string;
  startSeq: number;
  end: string;
  endSeq: number | null;
}
interface TraceEmotion {
  from: string;
  to: string;
  trigger: string;
  changed: boolean;
  turnIndex: number | undefined;
}
interface TraceEvent {
  seq: number | null;
  kind: string;
  actorId: string;
  turnId: number | null;
}
interface ConversationTraceShape {
  schema: string;
  events: TraceEvent[];
  turns: TraceTurn[];
  emotions: TraceEmotion[];
}

interface C4State {
  actors: Record<string, { speaking?: boolean; cueId?: string; emotion?: string; replyId?: string }>;
}

const servers: EncounterServer[] = [];
const leavers: Array<() => Promise<unknown>> = [];
const dirs: string[] = [];

afterEach(async () => {
  while (leavers.length > 0) {
    try {
      await leavers.pop()?.();
    } catch {
      // best-effort
    }
  }
  while (servers.length > 0) {
    try {
      await servers.pop()?.close();
    } catch {
      // best-effort
    }
  }
  while (dirs.length > 0) {
    await rm(dirs.pop() as string, { recursive: true, force: true });
  }
});

async function waitFor(condition: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (condition()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function state(server: EncounterServer): C4State {
  return JSON.parse(server.getStateJSON()) as C4State;
}

function trace(server: EncounterServer): ConversationTraceShape {
  return (server as unknown as { getConversationTrace(): ConversationTraceShape }).getConversationTrace();
}

async function boot(traceDir?: string): Promise<{ server: EncounterServer; connection: SyncConnection }> {
  const server = await (createEncounterServer as (o: Record<string, unknown>) => Promise<EncounterServer>)(
    traceDir ? { traceDir } : {},
  );
  servers.push(server);
  const connection = await connect(server.url, { roomOptions: { actors: ["a1", "a2"] } });
  leavers.push(() => connection.leave());
  return { server, connection };
}

/** C3 script: complete, interrupt, complete. */
async function runScript(server: EncounterServer, connection: SyncConnection): Promise<void> {
  await connection.sendIntent("select-actor", { actorId: "a1" });
  await connection.sendIntent("utterance-start", {});
  await connection.sendIntent("utterance-end", {});
  await waitFor(() => trace(server).turns[0]?.end === "completed", 15000, "turn 1 completes");
  await connection.sendIntent("utterance-start", {});
  await connection.sendIntent("utterance-end", {});
  await connection.sendIntent("utterance-start", {});
  await connection.sendIntent("utterance-end", {});
  await waitFor(() => trace(server).turns[2]?.end === "completed", 15000, "turn 3 completes");
}

describe("xr-sync-server C4 turn content and conversation trace", () => {
  it("each actor turn syncs its scripted cueId; emotion follows the conversation-policy engine", async () => {
    const { server, connection } = await boot();
    expect(state(server).actors["a1"]?.cueId).toBe("");
    expect(state(server).actors["a1"]?.emotion).toBe("neutral");

    await connection.sendIntent("select-actor", { actorId: "a1" });
    await connection.sendIntent("utterance-start", {});
    await connection.sendIntent("utterance-end", {});
    const open = state(server).actors["a1"];
    const t1 = trace(server).turns[0];
    expect(open?.speaking).toBe(true);
    expect(open?.cueId).toMatch(/\S/);
    expect(open?.cueId).toBe(t1?.cueId);
    expect(open?.emotion).toBe("reassured");

    await waitFor(() => trace(server).turns[0]?.end === "completed", 15000, "turn 1 completes");
    await connection.sendIntent("utterance-start", {});
    await connection.sendIntent("utterance-end", {});
    await connection.sendIntent("utterance-start", {});
    await connection.sendIntent("utterance-end", {});
    await waitFor(() => trace(server).turns[2]?.end === "completed", 15000, "turn 3 completes");

    const t = trace(server);
    expect(new Set(t.turns.map((turn) => turn.cueId)).size).toBe(3);
    expect(t.emotions.map(({ from, to, trigger, changed }) => ({ from, to, trigger, changed }))).toEqual([
      { from: "neutral", to: "reassured", trigger: "learner_acknowledgement", changed: true },
      { from: "reassured", to: "reassured", trigger: "learner_acknowledgement", changed: false },
      { from: "reassured", to: "concerned", trigger: "learner_interruption", changed: true },
      { from: "concerned", to: "neutral", trigger: "learner_acknowledgement", changed: true },
    ]);
    expect(state(server).actors["a1"]?.emotion).toBe("neutral");
  }, 40000);

  it("the room persists a review-safe trace file on dispose", async () => {
    const dir = await mkdtemp(join(tmpdir(), "c4-trace-"));
    dirs.push(dir);
    const { server, connection } = await boot(dir);
    const sessionId = connection.sessionId;
    await runScript(server, connection);
    const live = trace(server);
    await connection.leave();
    await server.close();
    servers.splice(servers.indexOf(server), 1);

    const files = (await readdir(dir)).filter((f) => f.endsWith(".conversation-trace.json"));
    expect(files).toHaveLength(1);
    const raw = await readFile(join(dir, files[0] as string), "utf8");
    const persisted = JSON.parse(raw) as ConversationTraceShape;
    expect(persisted.schema).toBe(CONVERSATION_TRACE_SCHEMA);
    expect(persisted.turns).toEqual(live.turns);
    expect(persisted.emotions).toEqual(live.emotions);
    expect(persisted.events.map((e) => e.kind)).toEqual([
      "select-actor",
      "utterance-start",
      "utterance-end",
      "turn-completed",
      "utterance-start",
      "utterance-end",
      "utterance-start",
      "utterance-end",
      "turn-completed",
    ]);
    const seqs = persisted.events.map((e) => e.seq).filter((s): s is number => s !== null);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));

    // Review-safe: no learner session id, no reply text (text stays in the server table).
    expect(raw).not.toContain(sessionId);
    for (const reply of C3_REPLY_TABLE) {
      expect(raw).not.toContain(reply.text);
    }
  }, 40000);

  it("replay recomputes turns and emotions from events alone", async () => {
    const { server, connection } = await boot();
    await runScript(server, connection);
    const live = trace(server);
    const replayed = replayConversationTrace(live) as ConversationTraceShape;
    expect(replayed.turns).toEqual(live.turns);
    expect(replayed.emotions).toEqual(live.emotions);

    // Counterweight against a replay that copies its input: tampered derived
    // fields must be recomputed from events, not echoed back.
    const tampered: ConversationTraceShape = JSON.parse(JSON.stringify(live));
    (tampered.turns[0] as TraceTurn).replyId = "tampered";
    (tampered.emotions[0] as TraceEmotion).to = "anxious";
    const fromTampered = replayConversationTrace(tampered) as ConversationTraceShape;
    expect(fromTampered.turns).toEqual(live.turns);
    expect(fromTampered.emotions).toEqual(live.emotions);
  }, 40000);

  it("replay follows a payload actorId override, not only the last selection (root, post-author)", async () => {
    const { server, connection } = await boot();
    await connection.sendIntent("select-actor", { actorId: "a1" });
    await connection.sendIntent("utterance-start", {});
    await connection.sendIntent("utterance-end", { actorId: "a2" });
    const live = trace(server);
    expect(live.turns[0]?.actorId).toBe("a2");
    expect(state(server).actors["a2"]?.speaking).toBe(true);
    const replayed = replayConversationTrace(live) as ConversationTraceShape;
    expect(replayed.turns).toEqual(live.turns);
    expect(replayed.emotions).toEqual(live.emotions);
  });

  it("counterweight: the page cannot author cue or emotion", async () => {
    const { server, connection } = await boot();
    await connection.sendIntent("select-actor", { actorId: "a1" });
    await connection.sendIntent("utterance-start", { emotion: "anxious", cueId: "page-forged" } as Record<string, unknown>);
    await connection.sendIntent("utterance-end", { emotion: "anxious", cueId: "page-forged", trigger: "learner_dismissive" } as Record<string, unknown>);
    const a1 = state(server).actors["a1"];
    expect(a1?.cueId).not.toBe("page-forged");
    expect(a1?.emotion).toBe("reassured");
    expect(JSON.stringify(trace(server))).not.toContain("page-forged");
    expect(JSON.stringify(trace(server))).not.toContain("learner_dismissive");
  });
});

describe("conversation-replay subpath (WN2 MN2 route)", () => {
  // The website MN2 recompute imports replayConversationTrace through the
  // published ./conversation-replay subpath. This block binds the subpath's
  // module from inside the package: the same production replay recomputes
  // turns and emotions from events alone, ignoring stored copies.
  const oneTurn = () => ({
    schema: CONVERSATION_TRACE_SCHEMA,
    stationId: "",
    events: [
      { seq: 1, kind: "select-actor", actorId: "a", turnId: null },
      { seq: 2, kind: "utterance-start", actorId: "", turnId: null },
      { seq: 3, kind: "utterance-end", actorId: "a", turnId: 1, tag: "history_opqrst", match: "exact", modality: "typed" },
    ],
  });

  it("replays one off-cast turn through the published subpath, ignoring stored copies", () => {
    const stored = {
      ...oneTurn(),
      turns: [{ turnId: 1, actorId: "a", replyId: "tampered", cueId: "tampered", startSeq: 3, end: "completed", endSeq: null }],
      emotions: [{ from: "neutral", to: "anxious", trigger: "learner_acknowledgement", changed: true, turnIndex: 1 }],
    };
    const replayed = replayViaPublishedSubpath(stored as never) as ConversationTraceShape;
    expect(replayed.turns).toEqual([
      { turnId: 1, actorId: "a", replyId: "c3-ack-open", cueId: "cue-greeting-01", startSeq: 3, end: "open", endSeq: null },
    ]);
    expect(replayed.emotions).toEqual([
      { from: "neutral", to: "reassured", trigger: "learner_acknowledgement", changed: true, turnIndex: 1 },
    ]);
  });

  it("resolves a cast opening caption through the published caption bank", () => {
    const bank = createBankViaPublishedSubpath([edChestPainScenario], scenarioDialogueSeedBank);
    const scenarioId = edChestPainScenario.scenarioId;
    const patient = edChestPainScenario.actors.find((actor) => actor.role === "patient") ?? edChestPainScenario.actors[0]!;
    const caption = bank.resolve(scenarioId, patient.actorId, `${patient.actorId}:opening`, undefined);
    expect(caption).toBe(`${patient.displayName}: ${patient.openingUtterance}`);
    expect(bank.resolve("unknown-scenario", patient.actorId, `${patient.actorId}:opening`, undefined)).toBeNull();
  });
});

describe("C30 retry count in the trace", () => {
  const evt = (seq: number | null, kind: string, extra: Record<string, unknown> = {}) => ({ seq, kind, actorId: kind === "utterance-start" ? "" : "a", turnId: null, ...extra });
  const twoTurns = (retry?: unknown, kind = "utterance-end") => ({
    schema: CONVERSATION_TRACE_SCHEMA,
    stationId: "",
    events: [
      evt(1, "select-actor"),
      evt(2, "utterance-start"),
      evt(3, "utterance-end", { turnId: 1, tag: "speech_low_confidence", match: "fallback", modality: "speech", confidence: 0.2 }),
      evt(null, "turn-completed", { turnId: 1 }),
      evt(4, "select-actor"),
      evt(5, "utterance-start"),
      evt(6, kind, { turnId: 2, tag: "speech_low_confidence", match: "fallback", modality: "speech", confidence: 0.3, ...(retry === undefined ? {} : { retry }) }),
    ],
  });
  it("keeps a valid retry and a trace without one", () => {
    const kept = replayConversationTrace(twoTurns(1) as never).events.filter((e) => e.kind === "utterance-end");
    expect(kept.map((e) => (e as { retry?: number }).retry)).toEqual([undefined, 1]);
    expect(replayConversationTrace(twoTurns() as never).events.filter((e) => e.kind === "utterance-end").map((e) => (e as { retry?: number }).retry)).toEqual([undefined, undefined]);
  });
  it("refuses a malformed retry and a retry on an event that is not an utterance-end", () => {
    for (const bad of [0, -1, 1.5, 100, "1", null]) {
      expect(() => replayConversationTrace(twoTurns(bad) as never), JSON.stringify(bad)).toThrow(/replay-bad-trace/);
    }
    expect(() => replayConversationTrace(twoTurns(1, "utterance-start") as never)).toThrow(/replay-bad-trace/);
  });
  it("refuses a retry that does not match the actor's preceding low-confidence run, saturates at 99, accepts a legacy trace without retry", () => {
    const low = (seq: number, retry?: number) => evt(seq, "utterance-end", { turnId: seq, tag: "speech_low_confidence", match: "fallback", modality: "speech", confidence: 0.2, ...(retry === undefined ? {} : { retry }) });
    const typed = (seq: number, retry?: number) => evt(seq, "utterance-end", { turnId: seq, tag: "history_opqrst", match: "exact", modality: "typed", ...(retry === undefined ? {} : { retry }) });
    const make = (events: unknown[]) => ({ schema: CONVERSATION_TRACE_SCHEMA, stationId: "", events }) as never;
    expect(() => replayConversationTrace(make([low(1, 99)])), "retry on the first utterance").toThrow(/replay-bad-trace/);
    expect(() => replayConversationTrace(make([typed(1, 1)])), "retry on a typed first utterance").toThrow(/replay-bad-trace/);
    expect(() => replayConversationTrace(make([low(1), low(2, 2)])), "retry 2 after one low result").toThrow(/replay-bad-trace/);
    expect(() => replayConversationTrace(make([low(1), low(2, 1), typed(3, 3)])), "retry 3 after two low results").toThrow(/replay-bad-trace/);
    expect(() => replayConversationTrace(make([low(1), low(2, 1), typed(3, 2), typed(4, 1)])), "the run ended at the typed answer").toThrow(/replay-bad-trace/);
    expect(replayConversationTrace(make([low(1), low(2, 1), typed(3, 2), typed(4)])).events).toHaveLength(4);
    expect(replayConversationTrace(make([low(1), low(2), typed(3)])).events, "legacy trace without retry").toHaveLength(3);
    const saturated = [low(1), ...Array.from({ length: 99 }, (_, i) => low(i + 2, Math.min(i + 1, 99))), low(101, 99), typed(102, 99)];
    expect(replayConversationTrace(make(saturated)).events).toHaveLength(102);
  });
});
