import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import { describe, expect, it } from "vitest";
import { advanceExamFormRunStation, assembleExamForm, createDefaultClinicalSkillsBlueprint, createExamFormRun, createExamStationRunQueue, createExamStationRunQueueSnapshot, createExamTimingPlan, createStep2CsStyleSeedBlueprint, currentExamFormRunStation, evaluateBlueprintScenarioReadiness, evaluateScenarioVersionDrift, nextExamFormRunStation, parseExamStationRunQueueScenarioIds, persistExamStationRunQueueSnapshot, selectExamStationScenarios, startExamFormRun, tickExamFormRunClock, type ExamAssemblyPersistenceSink, type ExamStationRunQueueSnapshot } from "@openclinxr/exam-assembly";

describe("exam assembly", () => {
  // Single-station pilot: pass a one-scenario list so selection yields exactly one slot.
  // No-arg createDefaultClinicalSkillsBlueprint() defaults to [edChestPainScenario] -> ONE slot.
  // Pass the pool/bank for the multi-station form (STEP2CS_STATION_COUNT).
  const singleStationPilotBlueprint = () => createDefaultClinicalSkillsBlueprint([edChestPainScenario]);

  it("pilot blueprint from the scenario bank has enough slots for its declared break checkpoints", () => {
    // Multi-station path passes the bank/pool; no-arg remains single-station for additive runtimes.
    const blueprint = createDefaultClinicalSkillsBlueprint(scenarioBank);
    const latestBreak = Math.max(...blueprint.timing.breakAfterStationOrders);
    expect(blueprint.stationSlots.length).toBeGreaterThan(latestBreak);
    expect(blueprint.stationSlots).toHaveLength(12);
    expect(new Set(blueprint.stationSlots.map((slot) => slot.slotId)).size).toBe(12);
  });

  it("no-arg pilot blueprint stays single-station for additive learner runtimes", () => {
    const blueprint = createDefaultClinicalSkillsBlueprint();
    expect(blueprint.stationSlots).toHaveLength(1);
    expect(blueprint.stationSlots[0]?.slotId).toContain("ed_chest_pain");
  });

  const cases = [1, 2, 3].map((order) => ({ ...edChestPainScenario, scenarioId: `case_${order}` }));
  function scheduledBlueprint() {
    const blueprint = createDefaultClinicalSkillsBlueprint(cases);
    blueprint.stationSlots.reverse();
    blueprint.timing = {
      doorwaySeconds: 1, encounterSeconds: 2, noteSeconds: 1,
      breakAfterStationOrders: [2], breakSeconds: 37,
    };
    return blueprint;
  }

  it("includes the occupied break before the next station in the assembled schedule", () => {
    const blueprint = scheduledBlueprint();
    const form = assembleExamForm({ examFormId: "full", blueprint, scenarios: cases });
    expect(form.timingPlan).toEqual(createExamTimingPlan(blueprint));
    expect(form.timingPlan).toMatchObject({
      breakCheckpoints: [{ afterStationOrder: 2, atSecond: 8 }],
      breakWindows: [{ startsAtSecond: 8, endsAtSecond: 45, durationSeconds: 37 }],
      totalStationTimeSeconds: 12, totalBreakTimeSeconds: 37, totalFormTimeSeconds: 49,
    });
    expect(form.timingPlan?.stationWindows[2]).toMatchObject({
      slotId: blueprint.stationSlots[0]?.slotId,
      doorway: { startsAtSecond: 45, endsAtSecond: 46 },
      encounter: { startsAtSecond: 46, endsAtSecond: 48 },
      note: { startsAtSecond: 48, endsAtSecond: 49 },
    });
  });

  it("ends a short schedule at the last filled slot while retaining the coverage gap", () => {
    const blueprint = scheduledBlueprint();
    const form = assembleExamForm({ examFormId: "short", blueprint, scenarios: cases.slice(0, 2) });
    expect(form.coverage.stationCount).toEqual({ required: 3, actual: 2, ok: false });
    expect(form.assemblyIssues).toContain("missing_station_slots:1");
    expect(form.timingPlan).toMatchObject({
      stationWindows: [
        { stationOrder: 1, slotId: blueprint.stationSlots[2]?.slotId },
        { stationOrder: 2, slotId: blueprint.stationSlots[1]?.slotId },
      ],
      breakCheckpoints: [], breakWindows: [],
      totalStationTimeSeconds: 8, totalBreakTimeSeconds: 0, totalFormTimeSeconds: 8,
    });
  });

  it("keeps a form with no slots and no scenarios out of review", () => {
    const form = assembleExamForm({
      examFormId: "form_empty",
      blueprint: createDefaultClinicalSkillsBlueprint([]),
      scenarios: [],
    });

    expect(form.status).toBe("blueprint_incomplete");
    expect(form.coverage.stationCount).toEqual({ required: 0, actual: 0, ok: false });
    expect(form.assemblyIssues).toEqual(["empty_station_list"]);

    const unfilled = assembleExamForm({ examFormId: "form_unfilled", blueprint: singleStationPilotBlueprint(), scenarios: [] });
    expect(unfilled.assemblyIssues).toContain("missing_station_slots:1");
    expect(unfilled.assemblyIssues).not.toContain("empty_station_list");
  });

  it("assembles approved scenarios into an ordered exam form with complete coverage", () => {
    const blueprint = singleStationPilotBlueprint();
    const form = assembleExamForm({
      examFormId: "form_openclinxr_pilot_001",
      blueprint,
      scenarios: [edChestPainScenario],
    });

    expect(form.status).toBe("ready_for_review");
    expect(form.coverage.stationCount).toEqual({ required: 1, actual: 1, ok: true });
    expect(form.assemblyIssues).toEqual([]);
    expect(form.stationRefs).toEqual([
      {
        order: 1,
        scenarioId: "ed_chest_pain_priority_v1",
        scenarioVersion: 1,
        title: "ED Chest Pain With Nurse Interruption And Family Pressure",
      },
    ]);
    expect(form.coverage.missingTraceTags).toEqual([]);
    expect(form.coverage.coveredTraceTags).toEqual(edChestPainScenario.requiredTraceTags);
  });

  it("requires trace tags at the assigned station even with complete form coverage and reversed slots", () => {
    const pilot = singleStationPilotBlueprint();
    const first = { ...edChestPainScenario, requiredTraceTags: ["ecg_request"] };
    const second = { ...edChestPainScenario, scenarioId: "second_station", requiredTraceTags: ["teach_back"] };
    const slot = pilot.stationSlots[0]!;
    const blueprint = {
      ...pilot,
      requiredTraceTags: ["ecg_request", "teach_back"],
      stationSlots: [
        { ...slot, order: 2, slotId: "second", requiredTraceTags: ["teach_back"] },
        { ...slot, order: 1, slotId: "first", requiredTraceTags: ["ecg_request"] },
      ],
    };

    const swapped = assembleExamForm({ examFormId: "swapped", blueprint, scenarios: [second, first] });
    expect(swapped.coverage.missingTraceTags).toEqual([]);
    expect(swapped.assemblyIssues).toEqual([
      "missing_station_trace_coverage:first:ecg_request",
      "missing_station_trace_coverage:second:teach_back",
    ]);
    expect(swapped.status).toBe("coverage_incomplete");

    const matched = assembleExamForm({ examFormId: "matched", blueprint, scenarios: [first, second] });
    expect(matched.assemblyIssues).toEqual([]);
    expect(matched.status).toBe("ready_for_review");

    const rooms = blueprint.stationSlots.map((entry) => entry.slotId === "first" ? { ...entry, requiredEnvironmentIds: ["another_room"] } : entry);
    const short = assembleExamForm({ examFormId: "short", blueprint: { ...blueprint, stationSlots: rooms }, scenarios: [second] });
    expect(short.assemblyIssues).toContain("missing_station_slots:1");
    expect(short.assemblyIssues.filter((issue) => issue.startsWith("missing_station_trace") || issue.startsWith("station_environment"))).toEqual([]);
    expect(short.status).toBe("blueprint_incomplete");
  });

  it("marks forms with missing required coverage as incomplete", () => {
    const blueprint = {
      ...singleStationPilotBlueprint(),
      requiredTraceTags: [...edChestPainScenario.requiredTraceTags, "shared_decision_making"],
    };
    const form = assembleExamForm({
      examFormId: "form_openclinxr_pilot_coverage_gap",
      blueprint,
      scenarios: [edChestPainScenario],
    });

    expect(form.status).toBe("coverage_incomplete");
    expect(form.coverage.missingTraceTags).toEqual(["shared_decision_making"]);
  });

  it("deduplicates repeated blueprint trace requirements before coverage reporting", () => {
    const blueprint = {
      ...singleStationPilotBlueprint(),
      requiredTraceTags: [...edChestPainScenario.requiredTraceTags, "shared_decision_making", "shared_decision_making"],
    };
    const form = assembleExamForm({
      examFormId: "form_openclinxr_pilot_duplicate_blueprint_trace",
      blueprint,
      scenarios: [edChestPainScenario],
    });

    expect(form.coverage.missingTraceTags).toEqual(["shared_decision_making"]);
    expect(form.assemblyIssues.filter((issue) => issue === "missing_trace_coverage:shared_decision_making")).toHaveLength(1);
  });

  it("reports station count, environment, and safety-critical coverage gaps", () => {
    const defaultBlueprint = singleStationPilotBlueprint();
    const blueprint = {
      ...defaultBlueprint,
      stationSlots: [
        ...defaultBlueprint.stationSlots,
        {
          slotId: "station_002_behavioral_health_safety",
          order: 2,
          label: "Behavioral health safety planning",
          requiredEnvironmentIds: ["behavioral_health_private_room_v1"],
          requiredTraceTags: ["direct_suicide_question"],
        },
      ],
      requiredTraceTags: [...defaultBlueprint.requiredTraceTags, "direct_suicide_question"],
      requiredSafetyCriticalTraceTags: [...defaultBlueprint.requiredSafetyCriticalTraceTags, "direct_suicide_question"],
    };

    const form = assembleExamForm({
      examFormId: "form_openclinxr_pilot_missing_station",
      blueprint,
      scenarios: [edChestPainScenario],
    });

    expect(form.status).toBe("blueprint_incomplete");
    expect(form.coverage.stationCount).toEqual({ required: 2, actual: 1, ok: false });
    expect(form.coverage.missingEnvironmentIds).toEqual(["behavioral_health_private_room_v1"]);
    expect(form.coverage.missingSafetyCriticalTraceTags).toEqual(["direct_suicide_question"]);
    expect(form.assemblyIssues).toEqual(
      expect.arrayContaining([
        "missing_station_slots:1",
        "missing_environment_coverage:behavioral_health_private_room_v1",
        "missing_safety_critical_trace_coverage:direct_suicide_question",
      ]),
    );
  });

  it("detects scenario version drift after an exam form is assembled", () => {
    const form = assembleExamForm({
      examFormId: "form_openclinxr_pilot_001",
      blueprint: singleStationPilotBlueprint(),
      scenarios: [edChestPainScenario],
    });

    expect(evaluateScenarioVersionDrift(form, [{ ...edChestPainScenario, version: 2 }])).toEqual([
      {
        scenarioId: "ed_chest_pain_priority_v1",
        lockedVersion: 1,
        currentVersion: 2,
      },
    ]);
  });

  it("rejects unapproved scenarios before exam form lock", () => {
    expect(() =>
      assembleExamForm({
        examFormId: "form_unapproved",
        blueprint: singleStationPilotBlueprint(),
        scenarios: [{ ...edChestPainScenario, status: "draft" }],
      }),
    ).toThrow("Cannot assemble unapproved scenario");
  });

  it("creates a 12-station seed blueprint without making draft stations runnable", () => {
    const blueprint = createStep2CsStyleSeedBlueprint();
    expect(blueprint.stationSlots).toHaveLength(12);
    expect(blueprint.stationSlots.map((slot) => slot.order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(blueprint.timing).toEqual({
      doorwaySeconds: 60,
      encounterSeconds: 900,
      noteSeconds: 600,
      breakAfterStationOrders: [3, 6, 9],
    });
    expect(blueprint.requiredTraceTags).toEqual(expect.arrayContaining(["ecg_request", "teach_back", "stroke_team_activation", "interpreter_use"]));

    const readiness = evaluateBlueprintScenarioReadiness(blueprint, scenarioBank);
    expect(readiness.canAssembleReadyForm).toBe(false);
    expect(readiness.activationEligibleScenarioIds).toEqual(["ed_chest_pain_priority_v1"]);
    // Readiness is evaluated over the CANDIDATE POOL (the whole bank), not the assembled form, so
    // this is bank-derived: every bank scenario except the single activation-eligible one is blocked.
    expect(readiness.blockedScenarioIds).toHaveLength(scenarioBank.length - 1);
    expect(readiness.blockedScenarioIds).toContainEqual({ scenarioId: "ward_delirium_med_rec_v1", reason: "not_approved" });
  });

  it("derives deterministic station timing windows and break checkpoints", () => {
    const plan = createExamTimingPlan(createStep2CsStyleSeedBlueprint());
    expect(plan.stationWindows).toHaveLength(12);
    expect(plan.stationWindows[0]).toMatchObject({
      stationOrder: 1,
      doorway: { startsAtSecond: 0, endsAtSecond: 60 },
      encounter: { startsAtSecond: 60, endsAtSecond: 960 },
      note: { startsAtSecond: 960, endsAtSecond: 1560 },
    });
    expect(plan.breakCheckpoints).toEqual([
      { afterStationOrder: 3, atSecond: 4680 },
      { afterStationOrder: 6, atSecond: 9360 },
      { afterStationOrder: 9, atSecond: 14040 },
    ]);
    expect(plan.totalStationTimeSeconds).toBe(18720);
  });

  it("orders timing windows and break checkpoints deterministically when blueprint input is unsorted", () => {
    const blueprint = createStep2CsStyleSeedBlueprint();
    const unsortedBlueprint = {
      ...blueprint,
      stationSlots: [blueprint.stationSlots[2], blueprint.stationSlots[0], blueprint.stationSlots[1]].filter((slot) => slot !== undefined),
      timing: {
        ...blueprint.timing,
        breakAfterStationOrders: [3, 3, 1],
      },
    };

    const plan = createExamTimingPlan(unsortedBlueprint);

    expect(plan.stationWindows.map((window) => window.stationOrder)).toEqual([1, 2, 3]);
    expect(plan.breakCheckpoints).toEqual([
      { afterStationOrder: 1, atSecond: 1560 },
    ]);
  });

  it("assigns exam form station refs by sorted blueprint station order", () => {
    const blueprint = createStep2CsStyleSeedBlueprint();
    const unsortedBlueprint = {
      ...blueprint,
      stationSlots: [blueprint.stationSlots[2], blueprint.stationSlots[0], blueprint.stationSlots[1]].filter((slot) => slot !== undefined),
    };
    const approvedScenarios = scenarioBank.slice(0, 3).map((scenario) => ({
      ...scenario,
      status: "approved" as const,
      review: {
        clinical: "approved" as const,
        psychometric: "approved" as const,
        legal: "approved" as const,
        simulationQa: "approved" as const,
      },
    }));

    const form = assembleExamForm({
      examFormId: "form_unsorted_blueprint_station_refs",
      blueprint: unsortedBlueprint,
      scenarios: approvedScenarios,
    });

    expect(form.stationRefs.map((station) => [station.order, station.scenarioId])).toEqual([
      [1, approvedScenarios[0]?.scenarioId],
      [2, approvedScenarios[1]?.scenarioId],
      [3, approvedScenarios[2]?.scenarioId],
    ]);
  });

  it("creates a sequenced seed station run queue without unlocking draft stations", () => {
    const queue = createExamStationRunQueue(createStep2CsStyleSeedBlueprint(), scenarioBank);

    expect(queue.canStartLearnerExam).toBe(false);
    expect(queue.stationQueue).toHaveLength(12);
    expect(queue.summary).toEqual({
      activationReady: 1,
      draftBlocked: 11,
      governanceBlocked: 0,
      missingScenario: 0,
    });
    expect(queue.stationQueue[0]).toMatchObject({
      stationOrder: 1,
      scenarioId: "ed_chest_pain_priority_v1",
      scenarioVersion: 1,
      status: "activation_ready",
      blockers: [],
      timing: {
        note: { endsAtSecond: 1560 },
      },
    });
    expect(queue.stationQueue[8]).toMatchObject({
      stationOrder: 9,
      scenarioId: "clinic_abdominal_pain_interpreter_v1",
      status: "draft_blocked",
      blockers: ["scenario_not_approved"],
      timing: {
        doorway: { startsAtSecond: 12480 },
      },
    });
    expect(queue.breakCheckpoints).toEqual([
      { afterStationOrder: 3, atSecond: 4680 },
      { afterStationOrder: 6, atSecond: 9360 },
      { afterStationOrder: 9, atSecond: 14040 },
    ]);
  });

  it("carries the picked case's own coverage facts on its station queue item", () => {
    const queue = createExamStationRunQueue(createStep2CsStyleSeedBlueprint(), scenarioBank);

    expect(queue.stationQueue[0]?.coverageFacts).toEqual({
      environmentId: "ed_exam_bay_v1",
      safetyCriticalTraceTags: ["vitals_review", "ecg_request", "urgent_escalation", "team_communication"],
      requiredTraceTags: [
        "history_opqrst",
        "risk_factor_question",
        "associated_symptom_question",
        "vitals_review",
        "ecg_request",
        "urgent_escalation",
        "team_communication",
        "family_communication",
        "empathy_statement",
        "patient_note_submitted",
      ],
      actorRoles: ["patient", "family", "nurse"],
    });
  });

  it("reports no coverage facts for a missing station and a null setting for a case without one", () => {
    const { environment: omittedEnvironment, ...withoutSetting } = edChestPainScenario;
    void omittedEnvironment;
    const blueprint = createStep2CsStyleSeedBlueprint([withoutSetting]);
    const queue = createExamStationRunQueue(blueprint, [withoutSetting]);
    const missingQueue = createExamStationRunQueue(blueprint, []);

    expect(queue.stationQueue[0]?.coverageFacts?.environmentId).toBeNull();
    expect(queue.stationQueue[0]?.coverageFacts?.safetyCriticalTraceTags).toEqual(
      withoutSetting.governance.safetyCriticalTraceTags,
    );
    expect(missingQueue.stationQueue[0]?.scenarioId).toBeNull();
    expect(missingQueue.stationQueue[0]?.coverageFacts).toBeNull();
  });

  it("keeps approved scenarios blocked from learner launch when replayable dialogue seeds are missing", () => {
    const scenarioWithoutDialogueSeeds = {
      ...edChestPainScenario,
      scenarioId: "approved_missing_dialogue_replay_v1",
    };
    const blueprint = createStep2CsStyleSeedBlueprint([scenarioWithoutDialogueSeeds]);
    const readiness = evaluateBlueprintScenarioReadiness(blueprint, [scenarioWithoutDialogueSeeds]);

    expect(readiness.canAssembleReadyForm).toBe(false);
    expect(readiness.activationEligibleScenarioIds).toEqual([]);
    expect(readiness.blockedScenarioIds).toEqual([
      { scenarioId: "approved_missing_dialogue_replay_v1", reason: "dialogue_seed_not_ready" },
    ]);

    const queue = createExamStationRunQueue(blueprint, [scenarioWithoutDialogueSeeds]);
    expect(queue.canStartLearnerExam).toBe(false);
    expect(queue.summary).toEqual({
      activationReady: 0,
      draftBlocked: 0,
      governanceBlocked: 1,
      missingScenario: 0,
    });
    expect(queue.stationQueue[0]).toMatchObject({
      scenarioId: "approved_missing_dialogue_replay_v1",
      status: "governance_blocked",
      blockers: ["dialogue_seed_replay_not_ready"],
    });
  });

  it.each([1, 2])("ignores advancement before start for a run with %i station(s)", (count) => {
    const scenarios = Array.from({ length: count }, () => edChestPainScenario);
    const run = createExamFormRun({
      examRunId: "exam_run_before_start",
      examFormId: "form_before_start",
      blueprint: createStep2CsStyleSeedBlueprint(scenarios),
      scenarios,
    });
    const initialClock = { ...run.clock };
    const note = {
      phase: "complete",
      noteSubmitted: true,
      advanceReason: "patient_note_submitted_advancing",
      endedAtFormSecond: 1560,
    } as const;

    const premature = advanceExamFormRunStation(run, note);
    expect(premature).toBe(run);
    expect(premature.status).toBe("not_started");
    expect(premature.currentStationIndex).toBe(0);
    expect(premature.clock).toEqual(initialClock);
    expect(premature.stationOutcomes).toEqual([]);

    const advanced = advanceExamFormRunStation(startExamFormRun(premature), note);
    expect(advanced.stationOutcomes).toMatchObject([{ stationOrder: 1, noteSubmitted: true }]);
    expect(advanced.status).toBe(count === 1 ? "complete" : "in_progress");
    expect(advanced.currentStationIndex).toBe(count === 1 ? 0 : 1);

    for (const status of ["complete", "blocked"] as const) {
      const closed = { ...advanced, status };
      expect(advanceExamFormRunStation(closed, note)).toBe(closed);
    }
  });

  it("drives multi-station form run: blueprint → assembleExamForm → queue → form clock → outcomes", () => {
    // Two activation-ready slots (same approved fixture twice) exercise sequencing without draft blockers.
    const stationA = edChestPainScenario;
    const stationB = edChestPainScenario;
    const blueprint = createStep2CsStyleSeedBlueprint([stationA, stationB]);

    let run = createExamFormRun({
      examRunId: "exam_run_multi_station_001",
      examFormId: "form_multi_station_001",
      blueprint,
      scenarios: [stationA, stationB],
    });

    expect(run.examEquivalenceGate).toBe(false);
    expect(run.notEvidenceFor).toEqual(expect.arrayContaining(["exam_equivalence", "clinical_validity"]));
    expect(run.form.status).toBe("ready_for_review");
    expect(run.form.stationRefs).toHaveLength(2);
    expect(run.queue.canStartLearnerExam).toBe(true);
    expect(run.queue.stationQueue).toHaveLength(2);
    expect(run.status).toBe("not_started");
    expect(run.clock.totalStationTimeSeconds).toBe(3120);
    expect(run.clock.formElapsedSecond).toBe(0);
    expect(run.clock.formRemainingSecond).toBe(3120);

    run = startExamFormRun(run);
    expect(run.status).toBe("in_progress");
    expect(currentExamFormRunStation(run)?.scenarioId).toBe(stationA.scenarioId);
    expect(nextExamFormRunStation(run)?.scenarioId).toBe(stationB.scenarioId);

    run = tickExamFormRunClock(run, 1560);
    expect(run.clock.formElapsedSecond).toBe(1560);
    expect(run.clock.formRemainingSecond).toBe(1560);

    run = advanceExamFormRunStation(run, {
      phase: "complete",
      noteSubmitted: true,
      advanceReason: "patient_note_submitted_advancing",
      endedAtFormSecond: 1560,
      recordedAtIso: "2026-08-03T12:00:00.000Z",
    });

    expect(run.stationOutcomes).toHaveLength(1);
    expect(run.stationOutcomes[0]).toMatchObject({
      stationOrder: 1,
      scenarioId: stationA.scenarioId,
      phase: "complete",
      noteSubmitted: true,
      startedAtFormSecond: 0,
      endedAtFormSecond: 1560,
      advanceReason: "patient_note_submitted_advancing",
    });
    expect(run.status).toBe("in_progress");
    expect(run.currentStationIndex).toBe(1);
    expect(currentExamFormRunStation(run)?.scenarioId).toBe(stationB.scenarioId);

    run = advanceExamFormRunStation(run, {
      phase: "complete",
      noteSubmitted: true,
      advanceReason: "last_station_note_submitted_exam_complete",
      endedAtFormSecond: 3120,
      recordedAtIso: "2026-08-03T12:30:00.000Z",
    });

    expect(run.status).toBe("complete");
    expect(run.stationOutcomes).toHaveLength(2);
    expect(run.stationOutcomes.map((outcome) => outcome.stationOrder)).toEqual([1, 2]);
    expect(run.examEquivalenceGate).toBe(false);
  });

  it("keeps single-station form run additive and complete after one advance", () => {
    // Explicit one-scenario list keeps the additive single-station path; no-arg default is multi-station.
    const blueprint = createDefaultClinicalSkillsBlueprint([edChestPainScenario]);
    let run = createExamFormRun({
      examRunId: "exam_run_single_001",
      examFormId: "form_single_001",
      blueprint,
      scenarios: [edChestPainScenario],
    });
    run = startExamFormRun(run);
    expect(run.queue.stationQueue).toHaveLength(1);
    expect(nextExamFormRunStation(run)).toBeNull();

    run = advanceExamFormRunStation(run, {
      phase: "complete",
      noteSubmitted: true,
      advanceReason: "last_station_note_submitted_exam_complete",
      endedAtFormSecond: 1560,
      recordedAtIso: "2026-08-03T12:00:00.000Z",
    });

    expect(run.status).toBe("complete");
    expect(run.stationOutcomes).toHaveLength(1);
    expect(run.stationOutcomes[0]?.scenarioId).toBe(edChestPainScenario.scenarioId);
  });

  it("persists station-run-queue snapshot via injected ApiPersistenceSink-shaped sink (no mongo)", async () => {
    const queue = createExamStationRunQueue(createDefaultClinicalSkillsBlueprint([edChestPainScenario]), [edChestPainScenario]);
    const saved: ExamStationRunQueueSnapshot[] = [];
    const sink: ExamAssemblyPersistenceSink = {
      saveStationRunQueueSnapshot: (queueSnapshot) => {
        // Was `push(snapshot)` while the parameter shadowed an outer `snapshot`, so it pushed the
        // PARAMETER. Renaming the parameter alone would have silently changed which value is saved.
        saved.push(queueSnapshot);
      },
    };

    const snapshot = createExamStationRunQueueSnapshot({
      snapshotId: "queue_snapshot_learner_001",
      queue,
      reviewerId: "learner_runtime_local",
      createdAt: "2026-08-03T12:00:00.000Z",
    });
    const persisted = await persistExamStationRunQueueSnapshot(sink, snapshot);

    expect(persisted).toEqual(snapshot);
    expect(saved).toEqual([snapshot]);
    expect(saved[0]?.queue.stationQueue).toHaveLength(1);
    expect(saved[0]?.queue.canStartLearnerExam).toBe(true);
  });
});

describe("selectExamStationScenarios stationCount validation", () => {
  it("throws RangeError for fractional station counts before selection", () => {
    expect(() => selectExamStationScenarios([edChestPainScenario], 1.5)).toThrow(RangeError);
    expect(() => selectExamStationScenarios(scenarioBank.slice(0, 3), 1.5)).toThrow(
      /stationCount must be a finite integer/,
    );
    // negative fractions are not nonpositive integers; they must also be rejected
    expect(() => selectExamStationScenarios([edChestPainScenario], -1.5)).toThrow(RangeError);
  });

  it("throws RangeError for NaN and infinities even on empty banks", () => {
    for (const stationCount of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => selectExamStationScenarios([], stationCount)).toThrow(RangeError);
    }
  });

  it("preserves empty selection for nonpositive integers", () => {
    expect(selectExamStationScenarios([edChestPainScenario], 0)).toEqual([]);
    expect(selectExamStationScenarios([edChestPainScenario], -1)).toEqual([]);
    expect(selectExamStationScenarios([], -3)).toEqual([]);
  });

  it("preserves default size and author order for valid short banks", () => {
    const shortBank = scenarioBank.slice(0, 3);
    // default station count (STEP2CS_STATION_COUNT=12) is larger than bank: returns bank in author order
    expect(selectExamStationScenarios(shortBank)).toEqual(shortBank);
    // explicit valid count larger than bank also preserves author order
    expect(selectExamStationScenarios(shortBank, 12)).toEqual(shortBank);
  });
});

/**
 * PLANTED CONTRACT (#53) — producer and consumer are only coincidentally aligned.
 *
 * `createExamStationRunQueue` returns `{ stationQueue, … }` (`assembly.ts:196`). The learner runtime
 * parses `body.stationQueue` in `apps/ui-xr/src/learner-exam-scenario-source.ts:84`. They match
 * today and NOTHING binds them, because #43's tests drive the resolver with a hand-written mock —
 * so the contract under test is that mock, not this producer.
 *
 * The failure mode is what makes this worth a contract rather than a comment. If the shape drifts,
 * `extractStationQueueScenarioIds` returns `[]`, the resolver yields nothing, and the runtime falls
 * back to the fixture bank with no exception, no failing test and no log — silently restoring
 * exactly the state #43 existed to end, and indistinguishable from correct offline behaviour.
 *
 * The peer round killed the option I preferred. A shared TYPE looks free — `ExamStationRunQueueItem`
 * already exists — but a type does not fail when a route stops emitting the field at runtime, which
 * is the actual failure. It also rejected an app↔app test dependency (a new coupling class for one
 * test) and a third fixture file (a third thing that can drift).
 *
 * What it proposed instead, and what this contract assumes: the PARSER moves here, beside the
 * producer, and both apps import it from a package they already depend on
 * (`apps/ui-xr/package.json:17`, `apps/api/package.json:29`).
 *
 * NAME AND SIGNATURE ARE THE IMPLEMENTER'S CHOICE. This reads a `parseExamStationRunQueueScenarioIds`
 * export; if a different name or shape is better, change the call site here and say why in the
 * commit. What must not change: the parser is exercised against this producer's REAL return value,
 * never a hand-built object shaped like today's contract.
 */
describe("the station queue parser is bound to the producer (#53)", () => {
  it("parses createExamStationRunQueue output back to the scenario ids it was built from", async () => {
    const mod = await import("@openclinxr/exam-assembly") as Record<string, unknown>;
    const parse = mod["parseExamStationRunQueueScenarioIds"] as undefined | ((body: unknown) => string[]);
    expect(parse).toBeTypeOf("function");

    const scenarios = [edChestPainScenario];
    const queue = createExamStationRunQueue(createDefaultClinicalSkillsBlueprint(scenarios), scenarios);

    // The producer's own return value — not a literal shaped like today's response.
    const parsed = parse!(queue);
    expect(parsed).toContain(edChestPainScenario.scenarioId);
  });
});

describe("parseExamStationRunQueueScenarioIds", () => {
  it.each([
    { row: null },
    { row: "invalid" },
    { row: [] },
    { row: {} },
    { row: { scenarioId: 42 } },
    { row: { scenarioId: "" } },
  ])("rejects the whole queue for malformed middle row $row", ({ row }) => {
    const stationQueue = [{ scenarioId: "first" }, row, { scenarioId: "last" }];
    expect(() => parseExamStationRunQueueScenarioIds({ stationQueue })).toThrow("stationQueue[1].scenarioId");
  });

  it("skips explicit null IDs and preserves station order", () => {
    const stationQueue = [{ scenarioId: "z" }, { scenarioId: null }, { scenarioId: "a" }];
    expect(parseExamStationRunQueueScenarioIds({ stationQueue })).toEqual(["z", "a"]);
  });

  it("reads every ID the server may store, even a blank one", () => {
    const blank = { ...edChestPainScenario, scenarioId: " " };
    const queue = createExamStationRunQueue(createStep2CsStyleSeedBlueprint([blank]), [blank]);
    expect(parseExamStationRunQueueScenarioIds(queue)).toEqual([" "]);
  });

  it("accepts an empty queue", () => {
    expect(parseExamStationRunQueueScenarioIds({ stationQueue: [] })).toEqual([]);
  });
});

describe("queue coverage", () => {
  it("counts the full library but excludes unplaced cases from the exam", () => {
    const extra = {
      ...edChestPainScenario,
      scenarioId: "clinic_visit",
      environment: { environmentId: "clinic_room", name: "Clinic", description: "Clinic exam room" },
      actors: edChestPainScenario.actors.map((actor) => ({ ...actor, role: "medical_assistant" as const })),
      governance: { ...edChestPainScenario.governance, safetyCriticalTraceTags: ["clinic_check"] },
    };
    const { coverage } = createExamStationRunQueue(createDefaultClinicalSkillsBlueprint(), [edChestPainScenario, extra]);
    expect(coverage?.picked).toMatchObject({
      stationCount: 1,
      candidateCount: 2,
      clinicalSettings: ["ed_exam_bay_v1"],
      actorRoles: ["family", "nurse", "patient"],
      safetyCriticalTraceTags: [...edChestPainScenario.governance.safetyCriticalTraceTags].sort(),
    });
    expect(coverage?.library).toMatchObject({
      stationCount: 2,
      candidateCount: 2,
      clinicalSettings: expect.arrayContaining(["clinic_room"]),
      actorRoles: expect.arrayContaining(["medical_assistant"]),
      safetyCriticalTraceTags: expect.arrayContaining(["clinic_check"]),
    });
  });

  it("ignores empty stations when cases run out", () => {
    const blueprint = createDefaultClinicalSkillsBlueprint(scenarioBank);
    const { coverage, stationQueue } = createExamStationRunQueue(blueprint, [edChestPainScenario]);
    expect(stationQueue.length).toBeGreaterThan(1);
    expect(coverage?.picked).toMatchObject({ stationCount: 1, candidateCount: 1 });
    expect(coverage?.picked).toEqual(coverage?.library);
  });
});
