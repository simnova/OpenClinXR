import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { startEncounterSyncFromUrl, writeSyncedDoorwayEyebrow as writeEyebrowThrough } from "@openclinxr/xr-sync-client/headset";
import { createExamFlowAdvanceStatus } from "@openclinxr/xr-exam-flow";
import { describe, expect, it } from "vitest";

// C55' RED B: while the shell is joined to a synced rotation the Encounter Flow panel follows the server phase. The client dep
// onPhase(phase, remainingS) fires on the first snapshot and whenever (phase, remainingS) changes, never for replay or review-lobby
// rooms. The shell's onPhase body writes, from those two arguments only: the .timer-row label (#station-clock-label) = the phase
// name capitalised (Doorway, Encounter, Note, Break, Closed), #exam-flow-timer = "<Label> MM:SS left", #exam-flow-advance =
// "server rotation". The local updateExamFlowEvidence writes of timer and advance are skipped once syncedServerPhase holds. main.ts cannot
// be imported (it boots the page): its wiring is pinned by source and its on-screen position by the evidence/c55 stills.
const SRC = fileURLToPath(new URL(".", import.meta.url));
const MAIN = readFileSync(SRC + "main.ts", "utf8");
const MAIN_LINES_AT_BASE = 4419; // LAY2 2026-12-26: planned-layout adapters net 0 (behaviour in xr-scene builtBundlePlay; heading/clock folded onto existing lines) // P2 2026-12-25: conversation panel formatter moved to @openclinxr/xr-runtime-state, formatUnknownError wrapper deleted, 4719 -> 4693 // origin/main 62e2ae56f: card tsk_bf84681b185c6766 imports the eyebrow writer on the existing xr-sync-client/headset line (+0); 4724 after B'' tsk_0d56fb3d8be0c6d7 onTopicMenu own line (C49); 4776 after F4 2026-12-25 built-bundle play wiring (behaviour in xr-scene/rest) // PHY12 2026-12-26: direct-question wiring moved to xr-station createDirectActorUtteranceSubmit (22 readable lines replace the packed line, +21) and the dead _recordExamRunStationOutcome wrapper + its 2 import specifiers deleted (-41): 4693 -> 4673 // #800 2026-12-28: clinical-touch cluster extracted to apps/ui-xr/src/clinical-touch-runtime.ts behind createClinicalTouchRuntime deps (227-line block replaced by 15-line factory wiring, 9 now-unused imports dropped): 4673 -> 4453 // R2 load-telemetry 2026-12-28: boot/bundle load-timing helpers extracted to load-telemetry-runtime.ts behind createLoadTelemetryRuntime: 4453 -> 4419
const flush = async (): Promise<void> => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const ONPHASE = /onPhase: \(phase, remaining\) => \{\n([\s\S]*?)\n  \},\n/u;
const SYNC = "?encounterSync=ws://127.0.0.1:9";
const at = (phase: string, phaseRemainingS: number, stationIndex = 0, stationCount = 3): Record<string, unknown> => ({ phase, phaseRemainingS, stationIndex, stationCount });

interface Panel { label: string[]; timer: string[]; clock: string[]; advance: string[]; phases: Array<[string, number]>; synced: boolean[]; eyebrowPhases: string[]; selectors: string[] }

/** Drive the real client with snapshots and run the shell's onPhase body, taken verbatim from main.ts, against stand-in elements. */
async function drive(search: string, snapshots: Array<Record<string, unknown>>): Promise<Panel> {
  const panel: Panel = { label: [], timer: [], clock: [], advance: [], phases: [], synced: [], eyebrowPhases: [], selectors: [] };
  const sink = (into: string[]) => ({ set textContent(value: string) { into.push(value); } });
  const formatStationClock = (seconds: number): string => `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  const eyebrowSink = { textContent: "Doorway" };
  const requireElement = (selector: string): { textContent: string | null } => { panel.selectors.push(selector); return eyebrowSink; };
  const writeSyncedDoorwayEyebrow = (el: { textContent: string | null }, phase: string | undefined): string => {
    panel.eyebrowPhases.push(phase ?? "");
    return writeEyebrowThrough(el, phase);
  };
  const body = ONPHASE.exec(MAIN)?.[1];
  const make = new Function("examFlowTimer", "clock", "examFlowAdvance", "stationClockLabel", "formatStationClock", "record", "updateExamFlowEvidence", "writeSyncedDoorwayEyebrow", "requireElement", `let syncedServerPhase = "";\nlet breakClock = false;\nreturn (phase, remaining) => {\n(() => {${body ?? ""}\n})();\nrecord(syncedServerPhase !== "");\n};`);
  const run = make(sink(panel.timer), sink(panel.clock), sink(panel.advance), sink(panel.label), formatStationClock, (value: boolean) => panel.synced.push(value), () => undefined, writeSyncedDoorwayEyebrow, requireElement) as (phase: string, remaining: number) => void;
  let listener: ((s: unknown) => void) | undefined;
  await startEncounterSyncFromUrl({
    search,
    actorIds: () => [],
    register: () => undefined,
    play: () => undefined,
    publish: () => undefined,
    nowMs: () => 1,
    onStation: () => undefined,
    onPhase: (phase: string, remaining: number) => {
      panel.phases.push([phase, remaining]);
      if (body !== undefined) run(phase, remaining);
    },
    connectFn: async () => ({ sessionId: "s", sendIntent: async () => ({ status: "ack" }), onState: (fn: (s: unknown) => void) => { listener = fn; return () => undefined; }, leave: async () => undefined }) as never,
  } as never);
  for (const snapshot of snapshots) { listener?.({ serverTick: 1, turnId: 0, turnOwner: "none", actors: {}, learners: {}, ...snapshot }); await flush(); }
  return panel;
}

describe("the synced flow panel follows the server phase (C55')", () => {
  it("each server phase writes its exact label, timer and advance text", async () => {
    const panel = await drive(SYNC, [at("doorway", 12), at("encounter", 300), at("note", 90), at("break", 5), at("closed", 0)]);
    expect(panel.phases).toEqual([["doorway", 12], ["encounter", 300], ["note", 90], ["break", 5], ["closed", 0]]);
    expect(panel.label).toEqual(["Doorway", "Encounter", "Note", "Break", "Closed"]);
    expect(panel.timer).toEqual(["Doorway 00:12 left", "Encounter 05:00 left", "Note 01:30 left", "Break 00:05 left", "Closed 00:00 left"]);
    expect(panel.advance).toEqual(Array(5).fill("server rotation"));
    expect(panel.synced).toEqual(Array(5).fill(true));
  });

  it("the eyebrow recorder sees every server phase in order", async () => {
    const panel = await drive(SYNC, [at("doorway", 12), at("encounter", 300), at("note", 90), at("break", 5), at("closed", 0)]);
    expect(panel.eyebrowPhases).toEqual(panel.phases.map(([phase]) => phase));
    expect(panel.selectors).toEqual(Array(panel.phases.length).fill("#doorway-eyebrow"));
  });

  it("the timer counts down with the server second by second", async () => {
    const panel = await drive(SYNC, [at("encounter", 3), at("encounter", 2), at("encounter", 2), at("encounter", 1)]);
    expect(panel.timer).toEqual(["Encounter 00:03 left", "Encounter 00:02 left", "Encounter 00:01 left"]);
    expect(panel.clock).toEqual(["00:03", "00:02", "00:01"]);
  });

  it("a server remaining of 7 shows 7 whatever the local elapsed clock reads (the body reads no local clock)", async () => {
    const panel = await drive(SYNC, [at("encounter", 7)]);
    expect(panel.timer).toEqual(["Encounter 00:07 left"]);
    expect(panel.timer[0]).not.toContain("01:39");
    const body = ONPHASE.exec(MAIN)?.[1] ?? "";
    expect(body).not.toMatch(/elapsed|state\.|encounterElapsedSeconds|noteElapsedSeconds|evidence\./u);
  });

  it("no Break label is written after the last station: the panel only echoes the phases the server reports", async () => {
    const panel = await drive(SYNC, [at("encounter", 5, 2), at("note", 4, 2), at("closed", 0, 2)]);
    expect(panel.label).toEqual(["Encounter", "Note", "Closed"]);
    expect(panel.label).not.toContain("Break");
  });

  it("a phase outside the station phases (a stationless room's brief) writes nothing", async () => {
    const panel = await drive(SYNC, [at("brief", 0), at("", 0), at("encounter", 9)]);
    expect(panel.phases).toEqual([["encounter", 9]]);
    expect(panel.label).toEqual(["Encounter"]);
  });

  it("replay and review-lobby rooms get no onPhase (replay keeps the C48 'Replay' clock and gains no phase text)", async () => {
    expect((await drive(`${SYNC}&encounterReplayStation=slot-a`, [at("encounter", 5)])).phases).toEqual([]);
    expect((await drive(`${SYNC}&encounterReviewLobby=1`, [at("encounter", 5)])).phases).toEqual([]);
    expect(MAIN).toContain('onReplay: () => { replayClock = true; clock.textContent = "Replay"; },');
  });

  it("the local timer and advance writes are skipped once the room is synced, and are the only other writers", () => {
    const writers = (name: string) => MAIN.split("\n").filter((line) => new RegExp(`\\b${name}\\.textContent =`, "u").test(line)).map((line) => line.trim());
    expect(writers("examFlowTimer")).toHaveLength(2);
    // R3-1: the local advance write moved into @openclinxr/xr-exam-flow (main.ts calls .write), leaving the synced writer here.
    expect(writers("examFlowAdvance")).toHaveLength(1);
    expect(writers("stationClockLabel")).toHaveLength(1);
    expect(MAIN).toMatch(/if \(!syncedServerPhase\) \{\n\s*examFlowTimer\.textContent = evidence\.phase === "note"/u);
    expect(MAIN).toMatch(/examFlowAdvanceStatus\.write\(examFlowAdvance, evidence, nextScenarioId\);\n\s*\}\n\s*endEncounterButton\.disabled/u);
    expect(ONPHASE.exec(MAIN)?.[1] ?? "").toContain("syncedServerPhase = phase;");
    expect(ONPHASE.exec(MAIN)?.[1] ?? "").toContain("clock.textContent = formatStationClock(remaining);");
    expect(MAIN).toContain("if (!replayClock && !breakClock && !syncedServerPhase) clock.textContent = formatStationClock(state.elapsedSecond);");
  });

  it("the non-synced shell keeps the base label, timer and advance text byte for byte", () => {
    expect(MAIN).toContain('<span id="station-clock-label">${isEncounterSyncSearch(window.location.search) ? "Doorway" : "Encounter"}</span>');
    expect(MAIN).toContain('<strong id="station-clock">00:00</strong>');
    expect(MAIN).toContain("? `note ${formatStationClock(evidence.noteElapsedSeconds)} / ${formatStationClock(evidence.noteDurationSeconds)}`");
    expect(MAIN).toContain('? "exam sequence complete"');
    expect(MAIN).toContain(": `encounter ${formatStationClock(evidence.encounterElapsedSeconds)} / ${formatStationClock(evidence.encounterDurationSeconds)}`;");
    // R3-1 (prod-sweep): the advance text moved to @openclinxr/xr-exam-flow so a remote-sync
    // failure can override it; main.ts delegates to it.
    expect(MAIN).toContain("examFlowAdvanceStatus.write(examFlowAdvance, evidence, nextScenarioId);");
    const advanceStatus = createExamFlowAdvanceStatus();
    const sink = { textContent: "" as string | null };
    advanceStatus.write(sink, { canAdvanceToNextEncounter: true, fallbackLabel: null, lastAdvanceReason: null }, "station-2");
    expect(sink.textContent).toBe("ready for station-2");
    advanceStatus.write(sink, { canAdvanceToNextEncounter: true, fallbackLabel: null, lastAdvanceReason: null }, null);
    expect(sink.textContent).toBe("ready for completion");
    advanceStatus.write(sink, { canAdvanceToNextEncounter: false, fallbackLabel: null, lastAdvanceReason: null }, null);
    expect(sink.textContent).toBe("complete encounter, then submit a non-empty patient note");
    advanceStatus.write(sink, { canAdvanceToNextEncounter: false, fallbackLabel: "waiting on sync", lastAdvanceReason: "note pending" }, null);
    expect(sink.textContent).toBe("waiting on sync — note pending");
  });

  it("End encounter and Submit note follow the server phase while synced and keep the local rule otherwise (C57)", () => {
    const why = "C55' CW4 local gating -> C57 server-phase gating (tsk_7f187d0381ff7964): restoring the local-only gating is wrong, it leaves both buttons live during a synced Break";
    expect(MAIN, why).toContain('endEncounterButton.disabled = (syncedServerPhase || evidence.phase) !== "encounter";');
    expect(MAIN, why).toContain('submitNoteButton.disabled = (syncedServerPhase || evidence.phase) !== "note";');
    expect(MAIN, why).not.toContain('endEncounterButton.disabled = evidence.phase !== "encounter";');
    expect(MAIN, why).not.toContain('submitNoteButton.disabled = evidence.phase !== "note";');
  });

  it("main.ts stays line-neutral", () => {
    expect(MAIN.split("\n").length - (MAIN.endsWith("\n") ? 1 : 0)).toBeLessThanOrEqual(MAIN_LINES_AT_BASE);
  });
});
