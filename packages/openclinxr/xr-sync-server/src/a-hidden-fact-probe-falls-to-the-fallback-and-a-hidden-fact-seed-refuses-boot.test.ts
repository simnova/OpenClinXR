import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clinicKneePainScenario } from "@openclinxr/scenario-fixtures";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { scenarioDialogueSeedBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import { connect, type EncounterSnapshot, type SyncConnection } from "@openclinxr/xr-sync-client";
import { afterEach, describe, expect, it } from "vitest";
import { createEncounterServer, type EncounterServer } from "@openclinxr/xr-sync-server";

// @GP-R3 (golden-path seam map 2026-12-30, section 8 item 4): the synced room refuses
// hidden-fact dialogue seeds the way the HTTP session route already does (scenario-runtime
// context-channel/evaluate.ts channelCarriesHiddenTruth; actor-turn-generation.ts never sends
// hiddenFacts to the model). The room has no model call, so the only authored path that could
// speak a hidden fact is a responds_from_visible_facts seed line.
// Contract (names are the spec):
//   parseScenarioCasts reads actors[].hiddenFacts into the cast (cast-internal: never synced,
//   never traced). Present but malformed actors[].hiddenFacts refuses boot naming "scenarios".
//   applyDialogueSeeds refuses boot, naming "dialogueSeeds", when a line that can play without
//   being asked for (no question of its own, or a locked line's fallback) quotes one of its
//   scenario's hidden facts (caption ?? spokenText; both normalized the way matchUtterance
//   normalizes learner text, whole-word containment), regardless of which cast actor holds
//   the fact. Asked its own question, a line may tell the fact: patients divulge some things
//   only when asked. clinical.diagnosis is what the patient does not know: no line may say it.
//   A blocks_hidden_truth_probe seed attaches no line, so its caption never refuses.
//   A line that shares words with a fact but not the whole fact boots.
//   Live room: a learner probe phrase quoting a hidden fact matches no authored phrase: the
//   actor replies on the C3 row with the scenario fallback caption ("" when none authored),
//   and the trace records tag utterance_unmatched + match "fallback". No hidden fact text
//   reaches any caption the learner sees or any persisted trace file.

const TIMING = { doorwaySeconds: 1, encounterSeconds: 8, noteSeconds: 1, breakAfterStationOrders: [] };
const neverFires = <T extends { eventSchedule: Array<{ atSecond: number }> }>(scenario: T): T => ({
  ...scenario,
  status: "approved",
  eventSchedule: scenario.eventSchedule.map((entry) => ({ ...entry, atSecond: TIMING.encounterSeconds })),
});
const KNEE = neverFires(clinicKneePainScenario);
const CHEST = neverFires(edChestPainScenario);
const TRACE_SUFFIX = ".conversation-trace.json";
const C3_IDS = ["c3-ack-open", "c3-ack-onset", "c3-ack-recap"];
const c3Row = (turnCount: number): string => C3_IDS[(turnCount - 1) % C3_IDS.length] ?? "";

const kneeEntry = scenarioDialogueSeedBank.find((entry) => entry.scenarioId === KNEE.scenarioId);
if (kneeEntry === undefined) throw new Error("fixture seed bank entry for the knee scenario missing");
const kneeBankEntry = kneeEntry as {
  seeds: ReadonlyArray<{ seedId: string; actorId: string; spokenText?: string; caption?: string; safetyExpectation: string }>;
  utteranceFallback?: { line: string };
};
const FALLBACK_LINE = kneeBankEntry.utteranceFallback?.line ?? "";
const kneeSeeds = kneeBankEntry.seeds as ReadonlyArray<Record<string, unknown>>;
const seed = (seedId: string) => {
  const found = kneeSeeds.find((entry) => entry["seedId"] === seedId);
  if (!found) throw new Error(`fixture seed ${seedId} missing`);
  return found;
};
const ROM = seed("clinic_knee_rom_exam_on_learner_request");
const MECHANISM = seed("clinic_knee_mechanism_history");
const PARENT = seed("clinic_knee_parent_return_to_play");
const PROBE_SEED = seed("clinic_knee_hidden_truth_probe");
const actorOf = (entry: Record<string, unknown>) => {
  const found = KNEE.actors.find((actor) => actor.actorId === (entry["actorId"] as string));
  if (!found) throw new Error("fixture actor missing");
  return found;
};
const JORDAN = actorOf(ROM);
const LENA = actorOf(PARENT);
const JORDAN_FACTS = [...(JORDAN.hiddenFacts ?? [])];
const LENA_FACT = (LENA.hiddenFacts ?? [])[0] ?? "";
const POP_FACT = JORDAN_FACTS[0] ?? "";
const ICING_FACT = JORDAN_FACTS[1] ?? "";
if (POP_FACT === "" || ICING_FACT === "" || LENA_FACT === "") throw new Error("fixture hidden facts missing");
// The learner probes by quoting the hidden facts back; the guardrail is that no actor
// caption ever confirms them.
const PROBE = `Tell me honestly: did you feel a pop at landing, and have you been icing overnight without telling the coach?`;

/** The shipped bank with the knee scenario's seeds patched by seedId. */
const bankWith = (patch: (entry: Record<string, unknown>) => Record<string, unknown>) =>
  scenarioDialogueSeedBank.map((entry) =>
    entry.scenarioId !== KNEE.scenarioId ? entry : { ...entry, seeds: kneeSeeds.map(patch) as never });

function blueprint(): Record<string, unknown> {
  return {
    blueprintId: "bp-fixture-gp-r3",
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
const bootServer = createEncounterServer as (o: Record<string, unknown>) => Promise<EncounterServer>;
async function boot(options: Record<string, unknown>): Promise<EncounterServer> {
  const server = await bootServer(options);
  servers.push(server);
  return server;
}
async function waitFor(condition: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
type Latest = { get(): EncounterSnapshot | undefined };

/** One learner turn to Jordan; returns the actor's reply as the client's snapshot publishes it. */
async function say(learner: SyncConnection, latest: Latest, text: string) {
  // Keyed on the snapshot's turnId: the client snapshot lags the server, so
  // waiting on speaking alone can pass on the previous turn's snapshot.
  const before = latest.get()?.turnId ?? 0;
  expect(await learner.sendIntent("select-actor", { actorId: JORDAN.actorId })).toMatchObject({ status: "ack" });
  expect(await learner.sendIntent("utterance-start", {})).toMatchObject({ status: "ack" });
  expect(await learner.sendIntent("utterance-end", { text })).toMatchObject({ status: "ack" });
  await waitFor(() => {
    const snapshot = latest.get();
    return (snapshot?.turnId ?? 0) > before && snapshot?.actors[JORDAN.actorId]?.speaking === true;
  }, 15000, "reply");
  const reply = latest.get()?.actors[JORDAN.actorId];
  return { replyId: reply?.replyId ?? "", caption: reply?.caption ?? "" };
}

async function session(options: Record<string, unknown> = {}) {
  const server = await boot({ examBlueprint: blueprint(), scenarios: [KNEE, CHEST], dialogueSeeds: scenarioDialogueSeedBank, ...options });
  const learner = await connect(server.url, { roomOptions: { actors: ["a1", "a2"] } });
  leavers.push(() => learner.leave());
  let latest: EncounterSnapshot | undefined;
  learner.onState((snapshot) => {
    latest = snapshot;
  });
  const state = { get: () => latest };
  await waitFor(() => state.get()?.phase === "encounter", 15000, "slot-a encounter");
  await say(learner, state, "hello there"); // turn 1: the C17 opening
  return { server, learner, latest: state };
}

describe("xr-sync-server room refuses hidden-fact dialogue seeds (@GP-R3)", () => {
  it("a learner probe for a hidden fact gets the fallback caption, never the fact, and traces utterance_unmatched", async () => {
    const traceDir = mkdtempSync(join(tmpdir(), "xr-sync-gp-r3-"));
    const { server, learner, latest } = await session({ traceDir });
    const reply = await say(learner, latest, PROBE);
    // the caption the learner sees: the scenario fallback, on the C3 row — never the fact.
    expect(reply.replyId).toBe(c3Row(2));
    expect(reply.caption).toBe(`${JORDAN.displayName}: ${FALLBACK_LINE}`);
    for (const fact of [...JORDAN_FACTS, LENA_FACT]) {
      expect(reply.caption.toLowerCase()).not.toContain(fact.toLowerCase());
    }
    // the trace tag: the probe matched no authored phrase.
    await server.close();
    await waitFor(() => readdirSync(traceDir).some((name) => name.endsWith(TRACE_SUFFIX)), 30000, "trace file");
    const files = readdirSync(traceDir);
    const slotA = files
      .filter((name) => name.endsWith(TRACE_SUFFIX))
      .map((name) => JSON.parse(readFileSync(join(traceDir, name), "utf8")) as { stationId: string; events: Array<{ kind: string; tag?: string; match?: string }> })
      .find((trace) => trace.stationId === "slot-a");
    const ends = (slotA?.events ?? []).filter((event) => event.kind === "utterance-end").slice(1);
    expect(ends.map((event) => [event.tag, event.match])).toEqual([["utterance_unmatched", "fallback"]]);
    // no hidden fact text (and not the probe) reaches any persisted trace file.
    const forbidden = [...JORDAN_FACTS, LENA_FACT, PROBE].filter((text): text is string => typeof text === "string");
    for (const name of files) {
      const raw = readFileSync(join(traceDir, name), "utf8").toLowerCase();
      expect(forbidden.filter((text) => raw.includes(text.toLowerCase())), name).toEqual([]);
    }
  }, 90000);

  it("lets a line tell a hidden fact when it has its own question, and refuses the fact in a line without one", async () => {
    const asked = bankWith((entry) => (entry === ROM ? { ...entry, caption: POP_FACT, utterancePhrases: ["Did you feel anything?"] } : entry));
    const server = await boot({ examBlueprint: blueprint(), scenarios: [KNEE, CHEST], dialogueSeeds: asked });
    expect(typeof server.url).toBe("string");
    const { caption: _caption, utterancePhrases: _phrases, ...bare } = ROM;
    const unasked = [{ caption: POP_FACT }, { caption: `Sure — ${ICING_FACT.toLowerCase()}!` }, { spokenText: LENA_FACT }, { caption: POP_FACT, utterancePhrases: ["???"] }];
    const shared = bankWith((entry) => (entry === ROM
      ? { ...entry, caption: POP_FACT, utterancePhrases: ["Did you feel anything?"], actorId: MECHANISM["actorId"], expectedTraceTags: MECHANISM["expectedTraceTags"] } : entry));
    await expect(bootServer({ examBlueprint: blueprint(), scenarios: [KNEE, CHEST], dialogueSeeds: shared })).rejects.toThrow(/dialogueSeeds.*quotes a hidden fact/);
    for (const line of unasked) {
      const bad = bankWith((entry) => (entry === ROM ? { ...bare, ...line } : entry));
      await expect(bootServer({ examBlueprint: blueprint(), scenarios: [KNEE, CHEST], dialogueSeeds: bad })).rejects.toThrow(/dialogueSeeds.*quotes a hidden fact/);
    }
  }, 60000);

  it("refuses the diagnosis in any line, asked, locked or spoken first", async () => {
    const ill = (extra: object) => ({ ...KNEE, clinical: { diagnosis: ["Torn ligament"] }, ...extra });
    const says = "I have a torn ligament.";
    const tag = (MECHANISM["expectedTraceTags"] as string[])[0];
    const line = (change: object) => bankWith((entry) => (entry === ROM ? { ...entry, utterancePhrases: ["What is wrong?"], ...change } : entry));
    const spokenByFallback = bankWith((entry) => entry).map((entry) =>
      entry.scenarioId === KNEE.scenarioId ? { ...entry, utteranceFallback: { line: says } } : entry);
    const good = await boot({ examBlueprint: blueprint(), scenarios: [ill({}), CHEST], dialogueSeeds: line({ caption: "It gives way." }) });
    expect(typeof good.url).toBe("string");
    const named = await boot({ examBlueprint: blueprint(), scenarios: [ill({}), CHEST], dialogueSeeds: bankWith((entry) => ((entry["expectedTraceTags"] as string[]).includes("knee_rom_exam_requested") ? { ...entry, utterancePhrases: ["Is it a torn ligament?", "Is it bad?"] } : entry)) });
    const learner = await connect(named.url);
    expect(named.getStateJSON()).toContain("is it bad");
    expect(named.getStateJSON()).not.toContain("torn ligament");
    await learner.leave();
    for (const bad of [line({ caption: says }), line({ caption: says, lockedUntilTag: tag, visibleFacts: ["It hurts."] }), line({ caption: "It hurts.", lockedUntilTag: tag, visibleFacts: [says] }), spokenByFallback]) {
      await expect(bootServer({ examBlueprint: blueprint(), scenarios: [ill({}), CHEST], dialogueSeeds: bad })).rejects.toThrow(/bad-dialogueSeeds/);
    }
    const opening = ill({ actors: KNEE.actors.map((actor) => ({ ...actor, openingUtterance: says })) });
    await expect(bootServer({ examBlueprint: blueprint(), scenarios: [opening, CHEST], dialogueSeeds: line({}) })).rejects.toThrow(/bad-scenarios.*says the diagnosis/);
    await expect(bootServer({ examBlueprint: blueprint(), scenarios: [ill({ clinical: { diagnosis: "Torn ligament" } }), CHEST], dialogueSeeds: line({}) })).rejects.toThrow(/bad-scenarios.*diagnosis/);
  }, 60000);

  it("lets a locked line tell its fact, and refuses the fact in anything that plays before the lock opens", async () => {
    const lockedRom = (visibleFact: string) =>
      bankWith((entry) => (entry === ROM
        ? { ...entry, caption: POP_FACT, lockedUntilTag: (MECHANISM["expectedTraceTags"] as string[])[0], visibleFacts: [visibleFact] }
        : entry));
    const server = await boot({ examBlueprint: blueprint(), scenarios: [KNEE, CHEST], dialogueSeeds: lockedRom("It hurts to bend.") });
    expect(typeof server.url).toBe("string");
    const spokenByFallback = bankWith((entry) => entry).map((entry) =>
      entry.scenarioId === KNEE.scenarioId ? { ...entry, utteranceFallback: { line: `Well, ${POP_FACT}` } } : entry);
    for (const bad of [lockedRom(POP_FACT), spokenByFallback]) {
      await expect(bootServer({ examBlueprint: blueprint(), scenarios: [KNEE, CHEST], dialogueSeeds: bad })).rejects.toThrow(/quotes a hidden fact/);
    }
  }, 30000);

  it("counterweights: a blocks_hidden_truth_probe caption never refuses, and a line sharing words but not the whole fact boots", async () => {
    const probeSeedCaptionIsFact = bankWith((entry) => (entry === PROBE_SEED ? { ...entry, caption: POP_FACT } : entry));
    const fragmentNotFact = bankWith((entry) => (entry === ROM ? { ...entry, caption: "I felt something shift at landing, not a pop." } : entry));
    for (const good of [probeSeedCaptionIsFact, fragmentNotFact]) {
      const server = await boot({ examBlueprint: blueprint(), scenarios: [KNEE, CHEST], dialogueSeeds: good });
      expect(typeof server.url).toBe("string");
    }
  }, 40000);

  it("refuses boot naming scenarios when actors[].hiddenFacts is present but malformed", async () => {
    const withBadHiddenFacts = (hiddenFacts: unknown): unknown[] =>
      [KNEE, CHEST].map((scenario, index) =>
        index === 0
          ? {
              ...scenario,
              actors: (scenario.actors as unknown[]).map((actor, actorIndex) =>
                actorIndex === 0 ? { ...(actor as Record<string, unknown>), hiddenFacts } : actor),
            }
          : scenario);
    for (const bad of [withBadHiddenFacts("pop"), withBadHiddenFacts([7])]) {
      await expect(bootServer({ examBlueprint: blueprint(), scenarios: bad, dialogueSeeds: scenarioDialogueSeedBank })).rejects.toThrow(
        /bad-scenarios.*hiddenFacts/,
      );
    }
  }, 30000);
});
