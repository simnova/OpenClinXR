import { InMemoryTraceLedger } from "@cellix/trace-ledger";
import { createEdChestPainPlaceholderManifests, InMemoryAssetRegistry } from "@openclinxr/asset-registry";
import {
  createDefaultModelGateway,
  LocalModelProviderAdapter,
  MockModelProviderAdapter,
} from "@openclinxr/model-gateway";
import { createDefaultVoiceGateway, LocalVoiceProviderAdapter, MockVoiceProviderAdapter } from "@openclinxr/voice-gateway";
import { beforeEach, describe, expect, it } from "vitest";
import { ScenarioRuntime } from "@openclinxr/scenario-runtime";
// ScheduledEvent and Scenario are NOT re-exported from this package's entrypoint; they are
// declared upstream. Importing them from their real homes keeps the entrypoint assertion for
// ScenarioRuntime honest without inventing exports this card did not contract.
import type { ScheduledEvent } from "@openclinxr/domain";
import type { Scenario } from "@openclinxr/shared-schemas";
// getScheduledEventsDue lives in @openclinxr/domain (station-state.ts:104-111), which
// scenario-runtime already depends on. It is NOT re-exported from this package's index.
import { createStationRun, getScheduledEventsDue } from "@openclinxr/domain";

// Build a minimal scenario with ONE eventSchedule entry at atSecond: 30
const scenarioWithEventAt30: Scenario = {
  scenarioId: "test_scheduled_event_at_30",
  version: 1,
  title: "Test Scenario - Scheduled Event at Second 30",
  status: "approved",
  review: {
    clinical: "approved",
    psychometric: "approved",
    legal: "approved",
    simulationQa: "approved",
  },
  clinicalObjectives: ["Test scheduled event dispatch"],
  actors: [
    {
      actorId: "test_actor_v1",
      role: "patient",
      displayName: "Test Actor",
      demeanor: "neutral",
      openingUtterance: "Hello.",
      communicationProfile: {
        styleFamily: "satir",
        style: "congruent",
        intensity: 0.5,
        baselineMood: ["neutral"],
        communicativeness: "Responds normally.",
        topicsToAvoid: [],
        adverseResponse: "",
        deescalationTriggers: [],
        escalationTriggers: [],
        culturalLanguageNotes: [],
      },
      hiddenFacts: [],
    },
  ],
  requiredTraceTags: [],
  eventSchedule: [
    {
      eventId: "test_scheduled_event_30",
      atSecond: 30,
      actorId: "test_actor_v1",
      tag: "test_scheduled_event",
    },
  ] as ScheduledEvent[],
  reviewRubric: [],
  governance: {
    scoreUseLabel: "formative_local_only",
    syntheticCaseDisclosure: "Test scenario for scheduled event dispatch.",
    validationStage: "stage_1_expert_reviewed",
    validationLimitations: [],
    requiredReviewerRoles: ["clinician", "psychometrician", "legal", "simulation_qa"],
    sourceIds: [],
    safetyCriticalTraceTags: [],
    hiddenFactPolicy: {
      learnerView: "redact_hidden_facts",
      disclosureRequiresTrigger: true,
    },
  },
  environment: {
    environmentId: "test_environment_v1",
    name: "Test Environment",
    description: "Test environment.",
  },
  equipment: [],
  assetNeeds: [],
};

function buildRuntime(scenario: Scenario): ScenarioRuntime {
  const assetRegistry = new InMemoryAssetRegistry();
  for (const manifest of createEdChestPainPlaceholderManifests()) {
    assetRegistry.upsert(manifest);
  }
  return new ScenarioRuntime({
    scenario,
    ledger: new InMemoryTraceLedger(),
    assetRegistry,
    modelGateway: createDefaultModelGateway({
      routeId: "actor-dialogue-offline-v1",
      adapters: [new MockModelProviderAdapter(), new LocalModelProviderAdapter({ providerId: "local-model" })],
    }),
    voiceGateway: createDefaultVoiceGateway({
      routeId: "voice-offline-v1",
      adapters: [new MockVoiceProviderAdapter(), new LocalVoiceProviderAdapter({ providerId: "local-voice" })],
    }),
  });
}

describe("An authored scheduled event reaches a runtime dispatcher", () => {
  beforeEach(() => {
    // Pin offline defaults
    delete process.env["OPENROUTER_API_KEY"];
    delete process.env["DEEPSEEK_API_KEY"];
    delete process.env["OPENCLINXR_LOCAL_LLAMA_BASE_URL"];
  });

  it("(1) does NOT appear at second 29", async () => {
    const runtime = buildRuntime(scenarioWithEventAt30);
    const session = await runtime.startSession({ learnerId: "learner_001", consentAccepted: true });
    runtime.startEncounter(session.stationRunId, { atSecond: 0 });

    // Call the method at second 29 - the event at 30 should NOT be emitted
    const mod = await import("@openclinxr/scenario-runtime");
    const runtimeClass = (mod as Record<string, unknown>)["ScenarioRuntime"] as
      undefined | { prototype?: Record<string, unknown> };
    const fn = runtimeClass?.prototype?.["advanceScheduledEvents"];
    expect(typeof fn).toBe("function");

    const emitted = runtime.advanceScheduledEvents(session.stationRunId, 29);
    expect(emitted).toEqual([]);
  });

  it("(2) appears EXACTLY ONCE at second 30", async () => {
    const runtime = buildRuntime(scenarioWithEventAt30);
    const session = await runtime.startSession({ learnerId: "learner_001", consentAccepted: true });
    runtime.startEncounter(session.stationRunId, { atSecond: 0 });

    const mod = await import("@openclinxr/scenario-runtime");
    const runtimeClass = (mod as Record<string, unknown>)["ScenarioRuntime"] as
      undefined | { prototype?: Record<string, unknown> };
    const fn = runtimeClass?.prototype?.["advanceScheduledEvents"];
    expect(typeof fn).toBe("function");

    const emitted = runtime.advanceScheduledEvents(session.stationRunId, 30);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.eventId).toBe("test_scheduled_event_30");
    expect(emitted[0]?.atSecond).toBe(30);
  });

  it("(3) does NOT reappear at second 31", async () => {
    const runtime = buildRuntime(scenarioWithEventAt30);
    const session = await runtime.startSession({ learnerId: "learner_001", consentAccepted: true });
    runtime.startEncounter(session.stationRunId, { atSecond: 0 });

    const mod = await import("@openclinxr/scenario-runtime");
    const runtimeClass = (mod as Record<string, unknown>)["ScenarioRuntime"] as
      undefined | { prototype?: Record<string, unknown> };
    const fn = runtimeClass?.prototype?.["advanceScheduledEvents"];
    expect(typeof fn).toBe("function");

    // First call at 30 emits the event
    const first = runtime.advanceScheduledEvents(session.stationRunId, 30);
    expect(first).toHaveLength(1);

    // Second call at 31 should NOT re-emit
    const second = runtime.advanceScheduledEvents(session.stationRunId, 31);
    expect(second).toEqual([]);
  });

  it("(4) the emitted set is read from the SESSION RECORD, not passed in by the test", async () => {
    const runtime = buildRuntime(scenarioWithEventAt30);
    const session = await runtime.startSession({ learnerId: "learner_001", consentAccepted: true });
    runtime.startEncounter(session.stationRunId, { atSecond: 0 });

    const mod = await import("@openclinxr/scenario-runtime");
    const runtimeClass = (mod as Record<string, unknown>)["ScenarioRuntime"] as
      undefined | { prototype?: Record<string, unknown> };
    const fn = runtimeClass?.prototype?.["advanceScheduledEvents"];
    expect(typeof fn).toBe("function");

    // First call at second 30
    const first = runtime.advanceScheduledEvents(session.stationRunId, 30);
    expect(first).toHaveLength(1);

    // Second call at the SAME second 30 - should emit nothing because the session record tracks it
    const second = runtime.advanceScheduledEvents(session.stationRunId, 30);
    expect(second).toEqual([]);
  });

  // Known-good control: getScheduledEventsDue is sound and tested
  it("(5) getScheduledEventsDue is reachable from the @openclinxr/domain ENTRYPOINT. MEASURED: domain/src/index.ts:15-19 re-exports only createStationRun, evaluateRequiredTraceTags and transitionStation from station-state.js. The helper this card wires is not exported at all, so no consumer outside the package can call it. Exporting it is part of the slice; domain/src/index.ts is in the write roots for that reason.", () => {
    const scenario = { eventSchedule: [{ eventId: "test", atSecond: 30, actorId: "a", tag: "t" }] as ScheduledEvent[] };
    const emitted = new Set<string>();
    const due = getScheduledEventsDue(scenario, 30, emitted);
    expect(due).toHaveLength(1);
    expect(due[0]?.eventId).toBe("test");
  });

  it("known-good control (GREEN ON HEAD): the @openclinxr/domain entrypoint is importable and its station-state exports resolve. This is the control that proves the import path in this file is sound, so a red above is about the missing export and not about module resolution.", () => {
    expect(typeof createStationRun).toBe("function");
    const run = createStationRun("ed_chest_pain_priority_v1", "learner_control");
    expect(run.stationRunId).toBeTruthy();
  });
});

describe("Simultaneous same-role encounter events sequence deterministically across locales", () => {
  beforeEach(() => {
    // Pin offline defaults, the same posture as the dispatcher describe above.
    delete process.env["OPENROUTER_API_KEY"];
    delete process.env["DEEPSEEK_API_KEY"];
    delete process.env["OPENCLINXR_LOCAL_LLAMA_BASE_URL"];
  });

  const SYNTH_PATIENT_ACTOR_ID = "synth_patient_v1";
  const SYNTH_PARENT_ACTOR_ID = "synth_parent_v1";
  const SYNTH_NURSE_ACTOR_ID = "synth_nurse_v1";

  /**
   * Synthetic schedule with every ordering hazard stacked at once, observed through the
   * public ScenarioRuntime surface (advanceScheduledEvents + advanceEnsemble) rather than
   * the internal roles module, per the clause-C1 public-interface rule:
   * - second 1 holds three SAME-role (patient) events "Z", "a", "b". The default-locale
   *   collation a bare localeCompare uses sorts "a" and "b" before "Z"; UTF-16 code unit
   *   order puts "Z" (U+005A) first. This is the set that flips between the collations.
   * - second 2 holds a parent event "A_parent_second_2" whose id sorts ahead of the
   *   patient's "z_patient_second_2": patient-before-parent precedence must beat eventId
   *   order, or "A" would own the second.
   * - second 3 holds the nurse event "0_nurse_second_3" (code-unit smallest id in the
   *   whole schedule) against a patient event: precedence must beat eventId order again,
   *   and the due nurse then takes the turn as an escalation interrupt of the patient
   *   owner — the interrupted-owner id is what makes the head of the order observable.
   */
  const syntheticSchedule: ScheduledEvent[] = [
    { eventId: "z_patient_second_0", atSecond: 0, actorId: SYNTH_PATIENT_ACTOR_ID, tag: "synthetic_patient" },
    { eventId: "Z_patient_second_1", atSecond: 1, actorId: SYNTH_PATIENT_ACTOR_ID, tag: "synthetic_patient" },
    { eventId: "a_patient_second_1", atSecond: 1, actorId: SYNTH_PATIENT_ACTOR_ID, tag: "synthetic_patient" },
    { eventId: "b_patient_second_1", atSecond: 1, actorId: SYNTH_PATIENT_ACTOR_ID, tag: "synthetic_patient" },
    { eventId: "A_parent_second_2", atSecond: 2, actorId: SYNTH_PARENT_ACTOR_ID, tag: "synthetic_parent" },
    { eventId: "z_patient_second_2", atSecond: 2, actorId: SYNTH_PATIENT_ACTOR_ID, tag: "synthetic_patient" },
    { eventId: "0_nurse_second_3", atSecond: 3, actorId: SYNTH_NURSE_ACTOR_ID, tag: "synthetic_nurse" },
    { eventId: "z_patient_second_3", atSecond: 3, actorId: SYNTH_PATIENT_ACTOR_ID, tag: "synthetic_patient" },
  ];

  function buildSyntheticEnsembleScenario(schedule: ScheduledEvent[]): Scenario {
    return {
      ...scenarioWithEventAt30,
      title: "Test Scenario - Synthetic Ensemble Ordering",
      actors: [
        { actorId: SYNTH_PATIENT_ACTOR_ID, role: "patient", displayName: "Synthetic Patient" },
        { actorId: SYNTH_PARENT_ACTOR_ID, role: "family", displayName: "Synthetic Parent" },
        { actorId: SYNTH_NURSE_ACTOR_ID, role: "nurse", displayName: "Synthetic Nurse" },
      ],
      eventSchedule: schedule,
    };
  }

  /** Deterministic Fisher-Yates (numerical-recipes LCG): shuffled, but never host-random. */
  function shuffledCopy<T>(items: readonly T[], seed: number): T[] {
    const copy = [...items];
    let state = seed >>> 0;
    for (let index = copy.length - 1; index > 0; index -= 1) {
      state = (state * 1664525 + 1013904223) >>> 0;
      const pick = state % (index + 1);
      const held = copy[index];
      const chosen = copy[pick];
      if (held !== undefined && chosen !== undefined) {
        copy[index] = chosen;
        copy[pick] = held;
      }
    }
    return copy;
  }

  type EnsembleStep = {
    step: string;
    ownerEventId: string | null;
    ownerRole: string | null;
    interruptionPolicy: string | null;
    interruptedOwnerActorId: string | null;
  };

  /**
   * Walk the public ensemble clock across the schedule's seconds. advanceEnsemble returns
   * the HEAD of the due-role order for its tick (the event that owns the turn), and
   * advanceScheduledEvents is the effect consumer that marks a tick's events emitted, so
   * each following tick's head shows exactly what exclusion and ordering decided.
   */
  async function observeEnsembleSequence(schedule: ScheduledEvent[]): Promise<EnsembleStep[]> {
    const runtime = buildRuntime(buildSyntheticEnsembleScenario(schedule));
    const session = await runtime.startSession({ learnerId: "learner_ensemble_determinism", consentAccepted: true });
    runtime.startEncounter(session.stationRunId, { atSecond: 0 });
    const at = (second: number) => runtime.advanceEnsemble(session.stationRunId, second);
    const record = (step: string, turn: ReturnType<typeof at>): EnsembleStep => ({
      step,
      ownerEventId: turn?.turnOwnerEvent?.eventId ?? null,
      ownerRole: turn?.ownerRole ?? null,
      interruptionPolicy: (turn?.trace.payload["interruptionPolicy"] as string | undefined) ?? null,
      interruptedOwnerActorId: (turn?.trace.payload["interruptedOwnerActorId"] as string | undefined) ?? null,
    });
    const steps: EnsembleStep[] = [];
    steps.push(record("head_at_second_0", at(0)));
    runtime.advanceScheduledEvents(session.stationRunId, 0);
    steps.push(record("head_at_second_2", at(2)));
    runtime.advanceScheduledEvents(session.stationRunId, 1);
    steps.push(record("head_at_second_1_after_emission", at(1)));
    steps.push(record("head_at_second_2_role_precedence", at(2)));
    runtime.advanceScheduledEvents(session.stationRunId, 2);
    steps.push(record("head_at_second_3_escalation", at(3)));
    return steps;
  }

  /** The one sequence the public ensemble clock may produce, whatever the host locale. */
  const canonicalSequence: EnsembleStep[] = [
    {
      step: "head_at_second_0",
      ownerEventId: "z_patient_second_0",
      ownerRole: "patient",
      interruptionPolicy: "owner_holds_turn",
      interruptedOwnerActorId: null,
    },
    {
      step: "head_at_second_2",
      ownerEventId: "Z_patient_second_1",
      ownerRole: "patient",
      interruptionPolicy: "owner_holds_turn",
      interruptedOwnerActorId: null,
    },
    {
      step: "head_at_second_1_after_emission",
      ownerEventId: null,
      ownerRole: null,
      interruptionPolicy: null,
      interruptedOwnerActorId: null,
    },
    {
      step: "head_at_second_2_role_precedence",
      ownerEventId: "z_patient_second_2",
      ownerRole: "patient",
      interruptionPolicy: "owner_holds_turn",
      interruptedOwnerActorId: null,
    },
    {
      step: "head_at_second_3_escalation",
      ownerEventId: "0_nurse_second_3",
      ownerRole: "nurse",
      interruptionPolicy: "nurse_escalation_interrupts",
      interruptedOwnerActorId: SYNTH_PATIENT_ACTOR_ID,
    },
  ];

  it("(6) orders simultaneous same-role events Z before a, identically across shuffled schedules", async () => {
    const canonical = await observeEnsembleSequence(syntheticSchedule);
    expect(canonical).toEqual(canonicalSequence);

    const shuffles = [
      [...syntheticSchedule].reverse(),
      ...[1, 2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31].map((seed) => shuffledCopy(syntheticSchedule, seed)),
    ];
    // Guard against a vacuous pass: the shuffles must actually differ from one another.
    expect(new Set(shuffles.map((schedule) => schedule.map((event) => event.eventId).join("|"))).size).toBeGreaterThan(1);

    for (const schedule of shuffles) {
      expect(await observeEnsembleSequence(schedule)).toEqual(canonicalSequence);
    }
  });

  it("(7) applies patient, parent, nurse precedence across actors within one second, ahead of eventId order", async () => {
    const steps = await observeEnsembleSequence(syntheticSchedule);
    // Second 2 holds the parent's "A_parent_second_2" (code-unit smaller than the
    // patient's "z_patient_second_2"); the patient owns the second anyway.
    const secondTwo = steps.find((step) => step.step === "head_at_second_2_role_precedence");
    expect(secondTwo?.ownerEventId).toBe("z_patient_second_2");
    expect(secondTwo?.ownerRole).toBe("patient");

    // Second 3 holds the nurse's "0_nurse_second_3" (code-unit smallest id in the whole
    // schedule) against the patient's "z_patient_second_3". The patient heads the order,
    // so the nurse takes the turn as an escalation interrupt of the PATIENT owner. If
    // eventId order leaked ahead of role precedence, the nurse would head instead, hold
    // the turn and interrupt nobody.
    const secondThree = steps.find((step) => step.step === "head_at_second_3_escalation");
    expect(secondThree?.interruptionPolicy).toBe("nurse_escalation_interrupts");
    expect(secondThree?.interruptedOwnerActorId).toBe(SYNTH_PATIENT_ACTOR_ID);
    expect(secondThree?.ownerRole).toBe("nurse");
  });

  it("(8) emits earlier seconds first, even when a later event's id sorts ahead", async () => {
    const steps = await observeEnsembleSequence(syntheticSchedule);
    // At second 0 only the second-0 event is due, and it owns the turn.
    expect(steps.find((step) => step.step === "head_at_second_0")?.ownerEventId).toBe("z_patient_second_0");

    // At second 2 (second 0 already emitted) the second-1 events still own the head ahead
    // of every second-2 event, including the parent's "A_parent_second_2" whose id sorts
    // ahead of the patient's "Z_patient_second_1" in code unit order.
    expect(steps.find((step) => step.step === "head_at_second_2")?.ownerEventId).toBe("Z_patient_second_1");
  });

  it("(9) excludes already emitted eventIds by id and keeps the surviving order", async () => {
    const steps = await observeEnsembleSequence(syntheticSchedule);
    // Seconds 0 and 1 were consumed by advanceScheduledEvents, so a tick at second 1
    // returns no turn at all: emitted ids are excluded, whatever their second or role.
    expect(steps.find((step) => step.step === "head_at_second_1_after_emission")).toEqual({
      step: "head_at_second_1_after_emission",
      ownerEventId: null,
      ownerRole: null,
      interruptionPolicy: null,
      interruptedOwnerActorId: null,
    });

    // The very next tick's head is the earliest SURVIVING event — the second-2 patient
    // event — because exclusion is by id: the emitted second-0/1 events never resurface.
    expect(steps.find((step) => step.step === "head_at_second_2_role_precedence")?.ownerEventId).toBe("z_patient_second_2");
  });
});
