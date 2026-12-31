import type { ExamAssemblyPersistenceSink } from "@openclinxr/xr-runtime-state";
import { describe, expect, it, vi } from "vitest";
import {
  buildExamFlowEvidence,
  buildExamFormRunEvidence,
  buildExamRunSummaryEvidence,
  createExamFlowStore,
  createFormRunState,
  readExamRunSummaryOutcomes,
  recordStationOutcome,
} from "@openclinxr/xr-exam-flow";

function stubAccessors(options: { persistenceSink?: ExamAssemblyPersistenceSink; noteText?: string } = {}) {
  const persistPhase: Array<unknown> = [];
  const persistOutcomes: Array<unknown> = [];
  let formRunState = createFormRunState({
    examRunId: "local_test",
    scenarioId: "ed_chest_pain_priority_v1",
    normalizedSequence: ["ed_chest_pain_priority_v1"],
  });
  const syncCalls: Array<{ atSecond: number; noteText: string; kind: string }> = [];
  const navigated: string[] = [];
  return {
    store: {
      getElapsedSecond: () => 0,
      getFormElapsedSecond: () => 0,
      getNoteText: () => options.noteText ?? "",
      getFormRunState: () => formRunState,
      setFormRunState: (next: typeof formRunState) => {
        formRunState = next;
      },
      getPersistenceSink: () => options.persistenceSink,
      getNextScenarioId: () => null,
      navigateToScenario: (next: string) => {
        navigated.push(next);
      },
      syncRemotePhase: (input: { atSecond: number; noteText: string; kind: string }) => {
        syncCalls.push(input);
      },
      persistPhaseTrace: (value: unknown) => {
        persistPhase.push(value);
      },
      persistOutcomes: (value: Parameters<Parameters<typeof createExamFlowStore>[1]["persistOutcomes"]>[0]) => {
        persistOutcomes.push(value);
      },
      readOutcomes: () => [],
      updateFormEvidence: () => {},
      readPhaseTraceJson: () => null,
      persistPhase,
      persistOutcomesList: persistOutcomes,
      syncCalls,
      navigated,
    },
  };
}

const IDENTITY = {
  examRunId: "exam_1",
  stationRunId: "station_run_1",
  scenarioId: "ed_chest_pain_priority_v1",
  stationOrder: 1,
  autoAdvanceOnNoteTimeout: true,
};

describe("exam flow store", () => {
  it("applies end_encounter and transitions encounter to note", () => {
    const { store } = stubAccessors();
    const flow = createExamFlowStore(
      {
        examRunId: "local_test",
        stationRunId: "station_run_local_test_ed_chest_pain_priority_v1_1",
        scenarioId: "ed_chest_pain_priority_v1",
        stationOrder: 1,
        encounterSeconds: 900,
        noteSeconds: 600,
        autoAdvanceOnNoteTimeout: true,
      },
      store,
    );
    expect(recordStationOutcome).toBeDefined();
    expect(buildExamFormRunEvidence).toBeDefined();
    expect(buildExamRunSummaryEvidence).toBeDefined();
    expect(readExamRunSummaryOutcomes).toBeDefined();
    flow.applyIntent("end_encounter");
    expect(store.persistPhase).toHaveLength(1);
    expect(store.syncCalls).toHaveLength(1);
  });

  it("never ends a phase because time ran out while the page was away", () => {
    const stub = stubAccessors({ noteText: "note" });
    let elapsed = 0;
    const store = createExamFlowStore(
      { ...IDENTITY, encounterSeconds: 900, noteSeconds: 600 },
      { ...stub.store, getElapsedSecond: () => elapsed },
    );

    elapsed = 1200;
    store.resume({ elapsedSecond: 1200, phaseTrace: store.getPhaseStore() });
    store.advanceForElapsedTime();
    expect(stub.store.syncCalls).toEqual([]);

    store.applyIntent("end_encounter");
    elapsed = 1799;
    store.advanceNoteForElapsedTime();
    expect(stub.store.syncCalls.map((call) => call.kind)).toEqual(["end_encounter"]);

    // The note began while the learner was here, so its own time still counts.
    elapsed = 1800;
    store.advanceNoteForElapsedTime();
    expect(stub.store.syncCalls.map((call) => call.kind)).toEqual(["end_encounter", "note_timer_elapsed"]);
  });

  it("keeps an overdue note open after a reload, and still ends an encounter resumed in time", () => {
    const first = stubAccessors({ noteText: "note" });
    let elapsed = 300;
    const accessors = { ...first.store, getElapsedSecond: () => elapsed };
    const before = createExamFlowStore({ ...IDENTITY, encounterSeconds: 900, noteSeconds: 600 }, accessors);
    before.applyIntent("end_encounter");

    const reloaded = stubAccessors({ noteText: "note" });
    const after = createExamFlowStore(
      { ...IDENTITY, encounterSeconds: 900, noteSeconds: 600 },
      { ...reloaded.store, getElapsedSecond: () => elapsed },
    );
    elapsed = 950;
    after.resume({ elapsedSecond: 950, phaseTrace: before.getPhaseStore() });
    after.advanceNoteForElapsedTime();
    expect(after.getPhaseStore()).toBe(before.getPhaseStore());
    expect(reloaded.store.syncCalls).toEqual([]);

    const inTime = stubAccessors();
    const resumed = createExamFlowStore(
      { ...IDENTITY, encounterSeconds: 900, noteSeconds: 600 },
      { ...inTime.store, getElapsedSecond: () => elapsed },
    );
    elapsed = 899;
    resumed.resume({ elapsedSecond: 899, phaseTrace: resumed.getPhaseStore() });
    resumed.advanceForElapsedTime();
    expect(inTime.store.syncCalls).toEqual([]);
    elapsed = 900;
    resumed.advanceForElapsedTime();
    expect(inTime.store.syncCalls.map((call) => call.kind)).toEqual(["encounter_timer_elapsed"]);
  });

  it("builds flow evidence with the phase transition visible", () => {
    const formRunState = createFormRunState({
      examRunId: "local_test",
      scenarioId: "ed_chest_pain_priority_v1",
      normalizedSequence: ["ed_chest_pain_priority_v1"],
    });
    const evidence = buildExamFlowEvidence({
      phaseView: {
        source: "local_exam_flow_fallback",
        fallbackActive: true,
        fallbackLabel: "local-only fallback",
        examRunId: "local_test",
        scenarioId: "ed_chest_pain_priority_v1",
        stationOrder: 1,
        phase: "note",
        lastAdvanceReason: "encounter_ended_note_phase_started",
        lastAdmittedSequence: 1,
        admittedCount: 2,
        encounterEndedAtSecond: 10,
        noteStartedAtSecond: 10,
        noteSubmitted: false,
        examEquivalenceGate: false,
        claimBoundary: "learner_ui_xr_canonical_phase_trace_not_exam_equivalence",
        notEvidenceFor: ["exam_equivalence", "clinical_validity", "scoring_validity", "quest_readiness"],
      },
      examRunId: "local_test",
      scenarioId: "ed_chest_pain_priority_v1",
      scenarioIndex: 0,
      totalScenarios: 1,
      encounterSeconds: 900,
      noteSeconds: 600,
      autoAdvanceOnNoteTimeout: true,
      nextScenarioId: null,
      refusalReason: null,
      elapsedSecond: 20,
      noteTextLength: 5,
    });
    expect(evidence.phase).toBe("note");
    expect(evidence.canAdvanceToNextEncounter).toBe(true);
    expect(formRunState).not.toBeNull();
  });

  it("warns once and keeps the accepted note path synchronous when queue snapshot persistence rejects", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { store } = stubAccessors({
      noteText: "Concern for acute coronary syndrome.",
      persistenceSink: {
        saveStationRunQueueSnapshot: async () => {
          throw new Error("queue store offline");
        },
      },
    });
    const flow = createExamFlowStore(
      {
        examRunId: "local_test",
        stationRunId: "station_run_local_test_ed_chest_pain_priority_v1_1",
        scenarioId: "ed_chest_pain_priority_v1",
        stationOrder: 1,
        encounterSeconds: 900,
        noteSeconds: 600,
        autoAdvanceOnNoteTimeout: true,
      },
      store,
    );

    expect(() => {
      flow.applyIntent("end_encounter");
      flow.applyIntent("submit_note");
    }).not.toThrow();
    for (let index = 0; index < 6; index += 1) await Promise.resolve();

    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      "[openclinxr:xr-exam-flow] queue snapshot persistence failed:",
      "queue store offline",
    );
    warn.mockRestore();
  });
});
