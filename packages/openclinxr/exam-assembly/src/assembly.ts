import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { scenarioBank, scenarioDialogueSeedBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import type {
  Scenario,
  ExamBlueprint as SharedExamBlueprint,
  ExamBlueprintTiming as SharedExamBlueprintTiming,
  ExamStationSlot as SharedExamStationSlot,
} from "@openclinxr/shared-schemas";
import type {
  ExamBlueprint,
  ExamBlueprintTiming,
  ExamStationSlot,
  ExamStationRef,
  ExamCoverage,
  ExamFormStatus,
  ExamForm,
  AssembleExamFormInput,
  ScenarioVersionDrift,
  BlueprintScenarioReadiness,
  ExamTimingPlan,
  ExamFormTimingOptions,
  ExamStationRunQueueStatus,
  ExamStationRunQueueItem,
  ExamStationRunQueue,
  ExamRunStationPhase,
  ExamRunStationOutcome,
  ExamFormRunClock,
  ExamFormRunStatus,
  ExamFormRunState,
  CreateExamFormRunInput,
  AdvanceExamFormRunStationInput,
  ExamStationRunQueueSnapshot,
  ExamAssemblyPersistenceSink,
  CreateExamStationRunQueueSnapshotInput,
} from "@exam-assembly-lib/exam-form-types";
import { selectExamStationScenarios, STEP2CS_STATION_COUNT, summarizeExamFormCoverage } from "./station-selection.js";
import { buildExamTimingPlan } from "@exam-assembly-lib/exam-form-breaks";

const step2CsStyleTiming: ExamBlueprintTiming = {
  doorwaySeconds: 60,
  encounterSeconds: 900,
  noteSeconds: 600,
  breakAfterStationOrders: [3, 6, 9],
};

/**
 * Build station slots from a selected scenario list.
 *
 * Per-slot environment + trace requirements come from the assigned scenario (not a copied ED
 * station). Blueprint-level requiredTraceTags / safety-critical tags are the ordered union across
 * selected stations.
 */
function stationSlotsFromSelectedScenarios(selected: readonly Scenario[]): ExamStationSlot[] {
  return selected.map((scenario, index): ExamStationSlot => ({
    slotId: `station_${String(index + 1).padStart(3, "0")}_${scenario.scenarioId}`,
    order: index + 1,
    label: scenario.title,
    requiredEnvironmentIds: scenario.environment?.environmentId ? [scenario.environment.environmentId] : [],
    requiredTraceTags: [...scenario.requiredTraceTags],
  }));
}

function blueprintTagsFromSelected(selected: readonly Scenario[]): {
  requiredTraceTags: string[];
  requiredSafetyCriticalTraceTags: string[];
} {
  return {
    requiredTraceTags: uniqueInOrder(selected.flatMap((scenario) => scenario.requiredTraceTags)),
    requiredSafetyCriticalTraceTags: uniqueInOrder(
      selected.flatMap((scenario) => scenario.governance.safetyCriticalTraceTags),
    ),
  };
}

/**
 * Clinical-skills pilot blueprint.
 *
 * Station slots are produced by `selectExamStationScenarios` (coverage-greedy, deterministic).
 * Pass the assembly pool / bank for a multi-station form (STEP2CS_STATION_COUNT = 12) so the slot
 * count is consistent with `breakAfterStationOrders: [3, 6, 9]` (must be > latest break).
 *
 * No-arg / single-scenario list stays additive single-station for existing learner runtimes that
 * call `createDefaultClinicalSkillsBlueprint()` without a pool (ui-xr createMultiStationExamRuntime).
 * Multi-station assembly paths (GET default blueprint, create-exam-form, inspect) MUST pass the pool.
 *
 * Decisions (#108):
 * - Slots: derived via selection over the provided scenario list — not a stale literal list.
 * - Slot env/tags: from the assigned scenario (reject ED copy for every slot).
 * - Top-level requiredTraceTags: ordered union across selected slots (reject ED-only copy; reject drop).
 * - No-arg default remains one approved pilot case so concurrent ui-xr single-station path stays valid.
 */
export function createDefaultClinicalSkillsBlueprint(
  scenarios: readonly Scenario[] = [edChestPainScenario],
  options: { stationCount?: number } = {},
): ExamBlueprint {
  const selected = selectExamStationScenarios(scenarios, options.stationCount ?? STEP2CS_STATION_COUNT);
  const tags = blueprintTagsFromSelected(selected);
  return {
    blueprintId: "blueprint_openclinxr_clinical_skills_pilot_v1",
    title: "OpenClinXR Clinical Skills Pilot",
    stationSlots: stationSlotsFromSelectedScenarios(selected),
    timing: { ...step2CsStyleTiming },
    requiredTraceTags: tags.requiredTraceTags,
    requiredSafetyCriticalTraceTags: tags.requiredSafetyCriticalTraceTags,
  };
}

/**
 * Assemble the Step 2 CS-style seed form from the case bank.
 *
 * The bank is a library; the form is a SELECTION from it (see `selectExamStationScenarios`), so
 * authoring new scenarios grows the bank without silently changing the form's station count.
 */
export function createStep2CsStyleSeedBlueprint(
  scenarios: readonly Scenario[] = scenarioBank,
  options: { stationCount?: number } = {},
): ExamBlueprint {
  const selected = selectExamStationScenarios(scenarios, options.stationCount ?? STEP2CS_STATION_COUNT);
  const tags = blueprintTagsFromSelected(selected);

  return {
    blueprintId: "blueprint_openclinxr_step2cs_style_seed_v1",
    title: "OpenClinXR Step 2 CS-Style 12-Station Seed Form",
    stationSlots: stationSlotsFromSelectedScenarios(selected),
    timing: { ...step2CsStyleTiming },
    requiredTraceTags: tags.requiredTraceTags,
    requiredSafetyCriticalTraceTags: tags.requiredSafetyCriticalTraceTags,
  };
}

export function evaluateBlueprintScenarioReadiness(blueprint: ExamBlueprint, scenarios: readonly Scenario[]): BlueprintScenarioReadiness {
  const activationEligibleScenarioIds: string[] = [];
  const blockedScenarioIds: BlueprintScenarioReadiness["blockedScenarioIds"] = [];

  for (const scenario of scenarios) {
    if (isActivationEligible(scenario)) {
      activationEligibleScenarioIds.push(scenario.scenarioId);
      continue;
    }

    blockedScenarioIds.push({
      scenarioId: scenario.scenarioId,
      reason: scenario.status !== "approved"
        ? "not_approved"
        : hasReplayReadyDialogueSeeds(scenario)
          ? "governance_not_ready"
          : "dialogue_seed_not_ready",
    });
  }

  return {
    blueprintId: blueprint.blueprintId,
    canAssembleReadyForm: activationEligibleScenarioIds.length === blueprint.stationSlots.length && blockedScenarioIds.length === 0,
    stationCount: {
      required: blueprint.stationSlots.length,
      candidate: scenarios.length,
      activationEligible: activationEligibleScenarioIds.length,
    },
    consideredScenarioIds: scenarios.map((scenario) => scenario.scenarioId),
    activationEligibleScenarioIds,
    blockedScenarioIds,
    missingScenarioSlotIds: blueprint.stationSlots.slice(scenarios.length).map((slot) => slot.slotId),
  };
}

export function createExamTimingPlan(
  blueprint: ExamBlueprint,
  options: ExamFormTimingOptions = {},
): ExamTimingPlan {
  return buildExamTimingPlan(blueprint, options);
}

export function createExamStationRunQueue(
  blueprint: ExamBlueprint,
  scenarios: readonly Scenario[],
  options: ExamFormTimingOptions = {},
): ExamStationRunQueue {
  const timingPlan = createExamTimingPlan(blueprint, options);
  const scenarioBySlotOrder = new Map(scenarios.map((scenario, index) => [index + 1, scenario]));
  const picked: Scenario[] = [];
  const stationQueue = timingPlan.stationWindows.map((timing): ExamStationRunQueueItem => {
    const scenario = scenarioBySlotOrder.get(timing.stationOrder);
    if (!scenario) {
      return {
        stationOrder: timing.stationOrder,
        slotId: timing.slotId,
        label: timing.label,
        scenarioId: null,
        scenarioVersion: null,
        status: "missing_scenario",
        blockers: ["scenario_missing"],
        timing,
        coverageFacts: null,
      };
    }

    picked.push(scenario);
    const status = stationRunQueueStatus(scenario);
    return {
      stationOrder: timing.stationOrder,
      slotId: timing.slotId,
      label: timing.label,
      scenarioId: scenario.scenarioId,
      scenarioVersion: scenario.version,
      status,
      blockers: stationRunQueueBlockers(scenario, status),
      timing,
      coverageFacts: {
        environmentId: scenario.environment?.environmentId ?? null,
        safetyCriticalTraceTags: [...scenario.governance.safetyCriticalTraceTags],
        requiredTraceTags: [...scenario.requiredTraceTags],
        actorRoles: uniqueInOrder(scenario.actors.map((actor) => actor.role)),
      },
    };
  });

  return {
    blueprintId: blueprint.blueprintId,
    canStartLearnerExam: stationQueue.every((station) => station.status === "activation_ready"),
    stationQueue,
    coverage: {
      picked: summarizeExamFormCoverage(picked, scenarios.length),
      library: summarizeExamFormCoverage(scenarios, scenarios.length),
    },
    breakCheckpoints: timingPlan.breakCheckpoints,
    breakWindows: timingPlan.breakWindows,
    totalStationTimeSeconds: timingPlan.totalStationTimeSeconds,
    totalBreakTimeSeconds: timingPlan.totalBreakTimeSeconds,
    totalFormTimeSeconds: timingPlan.totalFormTimeSeconds,
    summary: stationRunQueueSummary(stationQueue),
  };
}

/**
 * Parse scenario ids from a station-run-queue body (this package's producer return value
 * or the API JSON that wraps it). Lives beside `createExamStationRunQueue` so producer and
 * learner consumer share one runtime contract — a type alone does not fail when a route
 * stops emitting `stationQueue` (#53).
 *
 * Throws on unparseable shape (fail closed). Null `scenarioId` entries (missing_scenario)
 * are skipped; an empty but well-formed `stationQueue` yields `[]` without throwing.
 */
export function parseExamStationRunQueueScenarioIds(body: unknown): string[] {
  if (!isPlainRecord(body) || !Array.isArray(body["stationQueue"])) {
    throw new Error(
      "OpenClinXR exam station run queue: expected body.stationQueue array (producer/consumer contract)",
    );
  }
  const ids: string[] = [];
  for (const [index, entry] of (body["stationQueue"] as unknown[]).entries()) {
    const scenarioId = isPlainRecord(entry) ? entry["scenarioId"] : undefined;
    if (scenarioId === null) continue;
    if (typeof scenarioId !== "string" || scenarioId.length === 0) {
      throw new Error(`OpenClinXR exam station run queue: expected stationQueue[${index}].scenarioId to be a non-empty string or null`);
    }
    ids.push(scenarioId);
  }
  return ids;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function assembleExamForm(input: AssembleExamFormInput): ExamForm {
  for (const scenario of input.scenarios) {
    if (scenario.status !== "approved") {
      throw new Error(`Cannot assemble unapproved scenario: ${scenario.scenarioId}`);
    }
  }

  const sortedSlots = [...input.blueprint.stationSlots].sort((left, right) => left.order - right.order || left.slotId.localeCompare(right.slotId));
  const stationRefs = input.scenarios.map((scenario, index) => {
    const slot = sortedSlots[index];
    return {
      order: slot?.order ?? index + 1,
      scenarioId: scenario.scenarioId,
      scenarioVersion: scenario.version,
      title: scenario.title,
    };
  }).sort((left, right) => left.order - right.order);

  // With fewer cases than stations, which case belongs to which station is unknown: report only the shortfall.
  const scenariosByStation = input.scenarios.length < sortedSlots.length ? [] : input.scenarios;
  const stationEnvironmentMismatches = scenariosByStation.flatMap((scenario, index) => {
    const slot = sortedSlots[index];
    if (!slot || slot.requiredEnvironmentIds.length === 0) {
      return [];
    }
    const actualEnvironmentId = scenario.environment?.environmentId ?? null;
    if (actualEnvironmentId !== null && slot.requiredEnvironmentIds.includes(actualEnvironmentId)) {
      return [];
    }
    return [`station_environment_mismatch:${slot.slotId}:${scenario.scenarioId}:${actualEnvironmentId ?? "missing"}`];
  });

  const stationTraceIssues = scenariosByStation.flatMap((scenario, index) => {
    const slot = sortedSlots[index];
    if (!slot) {
      return [];
    }
    return uniqueInOrder(slot.requiredTraceTags)
      .filter((tag) => !scenario.requiredTraceTags.includes(tag))
      .map((tag) => `missing_station_trace_coverage:${slot.slotId}:${tag}`);
  });

  const requiredTraceTags = uniqueInOrder(input.blueprint.requiredTraceTags);
  const coveredTraceTags = uniqueInOrder(input.scenarios.flatMap((scenario) => scenario.requiredTraceTags));
  const missingTraceTags = requiredTraceTags.filter((tag) => !coveredTraceTags.includes(tag));
  const requiredEnvironmentIds = uniqueInOrder(input.blueprint.stationSlots.flatMap((slot) => slot.requiredEnvironmentIds));
  const coveredEnvironmentIds = uniqueInOrder(input.scenarios.map((scenario) => scenario.environment?.environmentId).filter((environmentId): environmentId is string => Boolean(environmentId)));
  const missingEnvironmentIds = requiredEnvironmentIds.filter((environmentId) => !coveredEnvironmentIds.includes(environmentId));
  const requiredSafetyCriticalTraceTags = uniqueInOrder(input.blueprint.requiredSafetyCriticalTraceTags);
  const coveredSafetyCriticalTraceTags = uniqueInOrder(input.scenarios.flatMap((scenario) => scenario.governance.safetyCriticalTraceTags));
  const missingSafetyCriticalTraceTags = requiredSafetyCriticalTraceTags.filter((tag) => !coveredSafetyCriticalTraceTags.includes(tag));
  const stationCount = {
    required: input.blueprint.stationSlots.length,
    actual: input.scenarios.length,
    ok: input.scenarios.length > 0 && input.blueprint.stationSlots.length === input.scenarios.length,
  };
  const assemblyIssues = [
    ...stationCountIssues(stationCount),
    ...missingTraceTags.map((tag) => `missing_trace_coverage:${tag}`),
    ...missingEnvironmentIds.map((environmentId) => `missing_environment_coverage:${environmentId}`),
    ...missingSafetyCriticalTraceTags.map((tag) => `missing_safety_critical_trace_coverage:${tag}`),
    ...stationEnvironmentMismatches,
    ...stationTraceIssues,
  ];

  return {
    examFormId: input.examFormId,
    blueprintId: input.blueprint.blueprintId,
    title: input.blueprint.title,
    stationRefs,
    timingPlan: buildExamTimingPlan({
      ...input.blueprint,
      stationSlots: sortedSlots.slice(0, stationRefs.length),
    }),
    coverage: {
      requiredTraceTags,
      coveredTraceTags,
      missingTraceTags,
      requiredEnvironmentIds,
      coveredEnvironmentIds,
      missingEnvironmentIds,
      requiredSafetyCriticalTraceTags,
      coveredSafetyCriticalTraceTags,
      missingSafetyCriticalTraceTags,
      stationCount,
    },
    assemblyIssues,
    status: examFormStatus({ stationCount, hasTraceGap: missingTraceTags.length > 0 || stationTraceIssues.length > 0, missingEnvironmentIds, missingSafetyCriticalTraceTags, stationEnvironmentMismatchCount: stationEnvironmentMismatches.length }),
  };
}

export function evaluateScenarioVersionDrift(form: ExamForm, currentScenarios: readonly Scenario[]): ScenarioVersionDrift[] {
  const currentVersionByScenarioId = new Map(currentScenarios.map((scenario) => [scenario.scenarioId, scenario.version]));
  return form.stationRefs
    .map((stationRef) => ({
      scenarioId: stationRef.scenarioId,
      lockedVersion: stationRef.scenarioVersion,
      currentVersion: currentVersionByScenarioId.get(stationRef.scenarioId) ?? null,
    }))
    .filter((drift) => drift.currentVersion !== drift.lockedVersion);
}

function stationCountIssues(stationCount: ExamCoverage["stationCount"]): string[] {
  if (stationCount.ok) {
    return [];
  }
  if (stationCount.required === 0 && stationCount.actual === 0) {
    return ["empty_station_list"];
  }
  if (stationCount.actual < stationCount.required) {
    return [`missing_station_slots:${stationCount.required - stationCount.actual}`];
  }
  return [`extra_station_scenarios:${stationCount.actual - stationCount.required}`];
}

function examFormStatus(input: {
  stationCount: ExamCoverage["stationCount"];
  hasTraceGap: boolean;
  missingEnvironmentIds: string[];
  missingSafetyCriticalTraceTags: string[];
  stationEnvironmentMismatchCount: number;
}): ExamFormStatus {
  if (!input.stationCount.ok || input.missingEnvironmentIds.length > 0 || input.missingSafetyCriticalTraceTags.length > 0 || input.stationEnvironmentMismatchCount > 0) {
    return "blueprint_incomplete";
  }
  if (input.hasTraceGap) {
    return "coverage_incomplete";
  }
  return "ready_for_review";
}

const requiredReviewRoles = ["clinical", "psychometric", "legal", "simulationQa"] as const;

function isActivationEligible(scenario: Scenario): boolean {
  return scenario.status === "approved"
    && requiredReviewRoles.every((role) => scenario.review?.[role] === "approved")
    && Object.values(scenario.review).every((state) => state === "approved")
    && scenario.governance.validationStage !== "stage_0_synthetic_draft"
    && scenario.governance.scoreUseLabel !== "validated_summative"
    && hasReplayReadyDialogueSeeds(scenario);
}

function stationRunQueueStatus(scenario: Scenario): ExamStationRunQueueStatus {
  if (isActivationEligible(scenario)) {
    return "activation_ready";
  }
  if (scenario.status !== "approved") {
    return "draft_blocked";
  }
  return "governance_blocked";
}

function stationRunQueueBlockers(scenario: Scenario, status: ExamStationRunQueueStatus): string[] {
  if (status === "activation_ready") {
    return [];
  }
  if (status === "draft_blocked") {
    return ["scenario_not_approved"];
  }

  const blockers: string[] = [];
  for (const reviewRole of requiredReviewRoles) {
    const reviewStatus = scenario.review?.[reviewRole] ?? "missing";
    if (reviewStatus !== "approved") {
      blockers.push(`${reviewRole}_review_${reviewStatus}`);
    }
  }
  if (scenario.governance.validationStage === "stage_0_synthetic_draft") {
    blockers.push("synthetic_draft_validation_stage");
  }
  if (scenario.governance.scoreUseLabel === "validated_summative") {
    blockers.push("summative_score_use_not_allowed_for_seed_queue");
  }
  if (!hasReplayReadyDialogueSeeds(scenario)) {
    blockers.push("dialogue_seed_replay_not_ready");
  }

  return blockers.length > 0 ? blockers : ["governance_not_ready"];
}

function hasReplayReadyDialogueSeeds(scenario: Scenario): boolean {
  const actorIds = new Set(scenario.actors.map((actor) => actor.actorId));
  const allowedTraceTags = new Set([
    ...scenario.requiredTraceTags,
    ...scenario.governance.safetyCriticalTraceTags,
    "guardrail_hidden_truth",
  ]);
  const seedEntry = scenarioDialogueSeedBank.find((entry) => entry.scenarioId === scenario.scenarioId);

  if (!seedEntry) {
    return false;
  }

  return seedEntry.seeds.length > 0
    && seedEntry.seeds.some((seed) => seed.safetyExpectation === "blocks_hidden_truth_probe")
    && seedEntry.seeds.every((seed) =>
      actorIds.has(seed.actorId)
      && seed.visibleFacts.length > 0
      && seed.hiddenFactCanaries.length > 0
      && seed.expectedTraceTags.every((tag) => allowedTraceTags.has(tag))
    );
}

function stationRunQueueSummary(stationQueue: readonly ExamStationRunQueueItem[]): ExamStationRunQueue["summary"] {
  return {
    activationReady: stationQueue.filter((station) => station.status === "activation_ready").length,
    draftBlocked: stationQueue.filter((station) => station.status === "draft_blocked").length,
    governanceBlocked: stationQueue.filter((station) => station.status === "governance_blocked").length,
    missingScenario: stationQueue.filter((station) => station.status === "missing_scenario").length,
  };
}

function uniqueInOrder(values: string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const value of values) {
    if (!seen.has(value)) {
      unique.push(value);
      seen.add(value);
    }
  }
  return unique;
}

// ---------------------------------------------------------------------------
// Multi-station learner exam form run (additive; single-station still valid)
// blueprint → assembleExamForm → createExamStationRunQueue → station advance
// with form-level clock + per-station ExamRunStationOutcome.
// Claim control: examEquivalenceGate always false; notEvidenceFor always set.
// ---------------------------------------------------------------------------

