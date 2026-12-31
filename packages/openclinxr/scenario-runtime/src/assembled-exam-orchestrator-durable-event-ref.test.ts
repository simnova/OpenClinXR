import type { ExamForm, ExamTimingPlan } from "@openclinxr/exam-assembly";
import { ASSEMBLED_EXAM_PHASE_BY_TYPE } from "@openclinxr/review-workflow";
import { describe, expect, it } from "vitest";
import {
  resumeAssembledExam,
  type AssembledExamAdmittedPhaseEvent,
  type AssembledExamLedgerResumeProjection,
} from "@openclinxr/scenario-runtime";

type AssembledExamLedgerStationBinding = Parameters<
  typeof resumeAssembledExam
>[0]["projection"]["orderedStations"][number];

const examRunId = "exam_run_orchestrator_001";
const examFormId = "form_orchestrator_001";
const blueprintId = "blueprint_orchestrator_v1";
const stationA = "run_station_a";
const stationB = "run_station_b";
const scenarioA = "ed_chest_pain_priority_v1";
const scenarioB = "peds_asthma_parent_anxiety_v1";

function coverage(): ExamForm["coverage"] {
  return {
    requiredTraceTags: [],
    coveredTraceTags: [],
    missingTraceTags: [],
    requiredEnvironmentIds: [],
    coveredEnvironmentIds: [],
    missingEnvironmentIds: [],
    requiredSafetyCriticalTraceTags: [],
    coveredSafetyCriticalTraceTags: [],
    missingSafetyCriticalTraceTags: [],
    stationCount: { required: 2, actual: 2, ok: true },
  };
}

function form(): ExamForm {
  return {
    examFormId,
    blueprintId,
    title: "Two-station resume form",
    stationRefs: [
      { order: 1, scenarioId: scenarioA, scenarioVersion: 1, title: "ED chest pain" },
      { order: 2, scenarioId: scenarioB, scenarioVersion: 1, title: "Peds asthma" },
    ],
    coverage: coverage(),
    assemblyIssues: [],
    status: "ready_for_review",
  };
}

function windowAt(startsAtSecond: number, durationSeconds: number) {
  return { startsAtSecond, endsAtSecond: startsAtSecond + durationSeconds, durationSeconds };
}

function timingPlan(): ExamTimingPlan {
  return {
    blueprintId,
    stationWindows: [
      {
        stationOrder: 1,
        slotId: "slot_a",
        label: "station 1",
        doorway: windowAt(0, 60),
        encounter: windowAt(60, 900),
        note: windowAt(960, 300),
      },
      {
        stationOrder: 2,
        slotId: "slot_b",
        label: "station 2",
        doorway: windowAt(1260, 60),
        encounter: windowAt(1320, 900),
        note: windowAt(2220, 300),
      },
    ],
    breakCheckpoints: [],
    breakWindows: [],
    totalBreakTimeSeconds: 0,
    totalStationTimeSeconds: 2520,
    totalFormTimeSeconds: 2520,
  };
}

function stations(): AssembledExamLedgerStationBinding[] {
  return [
    { stationOrder: 1, slotId: "slot_a", stationRunId: stationA, scenarioId: scenarioA, scenarioVersion: 1 },
    { stationOrder: 2, slotId: "slot_b", stationRunId: stationB, scenarioId: scenarioB, scenarioVersion: 1 },
  ];
}

function projection(
  events: AssembledExamAdmittedPhaseEvent[],
  overrides: Partial<AssembledExamLedgerResumeProjection> = {},
): AssembledExamLedgerResumeProjection {
  return {
    examRunId,
    formIdentity: { examRunId, examFormId, blueprintId },
    orderedStations: stations(),
    admittedPhaseEvents: events,
    omissions: [],
    ...overrides,
  };
}

function event(
  overrides: Partial<AssembledExamAdmittedPhaseEvent> & Pick<AssembledExamAdmittedPhaseEvent, "eventType">,
): AssembledExamAdmittedPhaseEvent {
  const sequence = overrides.sequence ?? 0;
  const stationRunId = overrides.stationRunId ?? stationA;
  const eventType = overrides.eventType;
  return {
    examRunId,
    stationRunId,
    sequence,
    eventType,
    atSecond: overrides.atSecond ?? 60,
    formAtSecond: overrides.formAtSecond ?? 60,
    scenarioId: overrides.scenarioId ?? scenarioA,
    stationOrder: overrides.stationOrder ?? 1,
    durableEventRef: overrides.durableEventRef ?? `durable://station-runs/${stationRunId}/events/${sequence}`,
    phase: ASSEMBLED_EXAM_PHASE_BY_TYPE[eventType],
    ...(overrides.advanceReason ? { advanceReason: overrides.advanceReason } : {}),
  };
}

function stationOneThrough(last: AssembledExamAdmittedPhaseEvent["eventType"]): AssembledExamAdmittedPhaseEvent[] {
  const types = ["encounter.started", "encounter.ended", "note.started", "note.submitted", "station.advanced"] as const;
  const end = types.indexOf(last);
  return types.slice(0, end + 1).map((eventType, index) =>
    event({
      eventType,
      sequence: index,
      atSecond: 60 + index * 10,
      formAtSecond: 60 + index * 10,
      ...(eventType === "station.advanced" ? { advanceReason: "patient_note_submitted_advancing" } : {}),
    }),
  );
}

describe("assembled exam orchestrator durableEventRef validation", () => {
  it("rejects a non-string durableEventRef on an otherwise valid projection", () => {
    const bad = {
      ...event({ eventType: "encounter.started", sequence: 0 }),
      durableEventRef: 42 as unknown as string,
    };
    expect(() =>
      resumeAssembledExam({ form: form(), timingPlan: timingPlan(), projection: projection([bad]) }),
    ).toThrow(/nonblank string durableEventRef/);
  });

  it("rejects an empty durableEventRef on an otherwise valid projection", () => {
    expect(() =>
      resumeAssembledExam({
        form: form(),
        timingPlan: timingPlan(),
        projection: projection([event({ eventType: "encounter.started", sequence: 0, durableEventRef: "" })]),
      }),
    ).toThrow(/nonblank string durableEventRef/);
  });

  it("rejects a whitespace-only durableEventRef on an otherwise valid projection", () => {
    expect(() =>
      resumeAssembledExam({
        form: form(),
        timingPlan: timingPlan(),
        projection: projection([event({ eventType: "encounter.started", sequence: 0, durableEventRef: "   \t  " })]),
      }),
    ).toThrow(/nonblank string durableEventRef/);
  });

  it("rejects repeated durableEventRef within a station without deduplicating", () => {
    const events = [
      event({ eventType: "encounter.started", sequence: 0, durableEventRef: "durable://same" }),
      event({ eventType: "encounter.ended", sequence: 1, atSecond: 70, formAtSecond: 70, durableEventRef: "durable://same" }),
    ];
    expect(() =>
      resumeAssembledExam({ form: form(), timingPlan: timingPlan(), projection: projection(events) }),
    ).toThrow(/duplicated durableEventRef/);
  });

  it("rejects repeated durableEventRef across stations without deduplicating", () => {
    const events = [
      ...stationOneThrough("station.advanced").map((e, i) => ({ ...e, durableEventRef: `durable://a/${i}` })),
      event({
        eventType: "encounter.started",
        stationRunId: stationB,
        scenarioId: scenarioB,
        stationOrder: 2,
        sequence: 0,
        atSecond: 1320,
        formAtSecond: 1320,
        durableEventRef: "durable://a/0",
      }),
    ];
    expect(() =>
      resumeAssembledExam({ form: form(), timingPlan: timingPlan(), projection: projection(events) }),
    ).toThrow(/duplicated durableEventRef/);
  });

  it("preserves original valid durableEventRefs in canonical station and phase order", () => {
    const stationAEvents = stationOneThrough("station.advanced").map((e, i) => ({
      ...e,
      durableEventRef: `durable://custom/a/${i}`,
    }));
    const stationBEvents = [
      event({
        eventType: "encounter.started",
        stationRunId: stationB,
        scenarioId: scenarioB,
        stationOrder: 2,
        sequence: 0,
        atSecond: 1320,
        formAtSecond: 1320,
        durableEventRef: "durable://custom/b/0",
      }),
    ];
    // Intentionally supply station B before station A in the projection array to
    // prove the orchestrator preserves canonical station/phase order in output.
    const decision = resumeAssembledExam({
      form: form(),
      timingPlan: timingPlan(),
      projection: projection([...stationBEvents, ...stationAEvents]),
    });

    expect(decision.action).toBe("resume_station");
    expect(decision.selectedStation?.stationOrder).toBe(2);
    expect(decision.durableEventRefs).toEqual([
      "durable://custom/a/0",
      "durable://custom/a/1",
      "durable://custom/a/2",
      "durable://custom/a/3",
      "durable://custom/a/4",
      "durable://custom/b/0",
    ]);
    // Original event objects are not mutated/reordered.
    expect(stationBEvents[0]?.durableEventRef).toBe("durable://custom/b/0");
    expect(stationAEvents[0]?.durableEventRef).toBe("durable://custom/a/0");
  });

  it("accepts distinct durableEventRefs for equal sequence numbers on separate runs", () => {
    const events = [
      ...stationOneThrough("station.advanced").map((e, i) => ({
        ...e,
        durableEventRef: `durable://run-a/${i}`,
      })),
      event({
        eventType: "encounter.started",
        stationRunId: stationB,
        scenarioId: scenarioB,
        stationOrder: 2,
        sequence: 0, // same sequence number as station A's first event
        atSecond: 1320,
        formAtSecond: 1320,
        durableEventRef: "durable://run-b/0",
      }),
      event({
        eventType: "encounter.ended",
        stationRunId: stationB,
        scenarioId: scenarioB,
        stationOrder: 2,
        sequence: 1,
        atSecond: 1330,
        formAtSecond: 1330,
        durableEventRef: "durable://run-b/1",
      }),
    ];

    const decision = resumeAssembledExam({
      form: form(),
      timingPlan: timingPlan(),
      projection: projection(events),
    });

    expect(decision.action).toBe("resume_station");
    expect(decision.selectedStation?.stationRunId).toBe(stationB);
    expect(decision.selectedStation?.lifecycle.durableEventRefs).toEqual([
      "durable://run-b/0",
      "durable://run-b/1",
    ]);
    expect(decision.durableEventRefs).toContain("durable://run-a/0");
    expect(decision.durableEventRefs).toContain("durable://run-b/0");
  });
});
