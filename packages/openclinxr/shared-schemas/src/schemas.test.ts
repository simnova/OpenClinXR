import { describe, expect, it } from "vitest";
import { validateAssetManifest, validateCaseEmotionPolicy, validateDynamicEncounterFactoryProjectionArtifact, validateProviderHealth, validateReviewPacket, validateScenario, validateTraceEvent } from "@openclinxr/shared-schemas";

/**
 * Actor-card shape is judged by the published scenario validator: the same
 * card nested as the scenario's only actor, every other field valid (the
 * approved shape from the first case below), so ok/not-ok is the card's.
 */
const NURSE_EVENT = { eventId: "nurse_vitals_change", atSecond: 420, actorId: "nurse_maria_alvarez_v1", tag: "vitals_review" };

function validateActorCardAsScenario(actorCard: unknown, eventSchedule: unknown[] = [NURSE_EVENT]) {
  return validateScenario(scenarioWithActors([actorCard], eventSchedule));
}

function scenarioWithActors(actors: unknown[], eventSchedule: unknown[] = []) {
  return {
    scenarioId: "ed_chest_pain_priority_v1",
    version: 1,
    title: "ED Chest Pain With Nurse Interruption",
    status: "approved",
    review: {
      clinical: "approved",
      psychometric: "approved",
      legal: "approved",
      simulationQa: "approved",
    },
    clinicalObjectives: ["Recognize possible ACS", "Escalate care"],
    actors,
    requiredTraceTags: ["ecg_request"],
    eventSchedule,
    reviewRubric: [{ rubricId: "urgent_recognition", label: "Urgent recognition", requiredTraceTags: ["ecg_request"] }],
    governance: {
      scoreUseLabel: "formative_local_only",
      syntheticCaseDisclosure: "Synthetic training case for local formative review only.",
      validationStage: "stage_1_expert_reviewed",
      validationLimitations: ["No outcomes validity evidence yet."],
      requiredReviewerRoles: ["clinician", "psychometrician", "legal", "simulation_qa"],
      sourceIds: ["src-step2cs-public-archive"],
      safetyCriticalTraceTags: ["ecg_request"],
      hiddenFactPolicy: {
        learnerView: "redact_hidden_facts",
        disclosureRequiresTrigger: true,
      },
    },
  };
}

describe("authored dialogue", () => {
  const scenario = scenarioWithActors([
    { actorId: "patient", role: "patient", displayName: "Robert" },
    { actorId: "nurse", role: "nurse", displayName: "Maria" },
  ]);
  function reply(seedId: string, actorId: string, ...utterancePhrases: string[]) {
    return {
      seedId, actorId, utterancePhrases,
      expectedTraceTags: [seedId],
      safetyExpectation: "responds_from_visible_facts",
      caption: "Right here.",
    };
  }

  it("identifies both replies when one actor has the same normalized question", () => {
    const seeds = [reply("first", "patient", "Where?"), reply("second", "patient", "where")];
    const result = validateScenario({ ...scenario, dialogue: { seeds } });
    expect(result).toMatchObject({ ok: false, errors: [expect.stringMatching(/reply 2 .*reply 1\b/i)] });
  });

  it("allows repetitions within a reply, overlapping phrases and reuse across actors", () => {
    const seeds = [
      reply("first", "patient", "Where?", "where"),
      reply("second", "patient", "Where exactly?"),
      reply("third", "nurse", "where"),
    ];
    expect(validateScenario({ ...scenario, dialogue: { seeds } }).ok).toBe(true);
  });
});

describe("OpenClinXR shared schemas", () => {
  it("accepts a reviewed ED chest pain scenario shape", () => {
    const result = validateScenario({
      scenarioId: "ed_chest_pain_priority_v1",
      version: 1,
      title: "ED Chest Pain With Nurse Interruption",
      status: "approved",
      review: {
        clinical: "approved",
        psychometric: "approved",
        legal: "approved",
        simulationQa: "approved",
      },
      clinicalObjectives: ["Recognize possible ACS", "Escalate care"],
      actors: [{ actorId: "patient_robert_hayes_v1", role: "patient", displayName: "Robert Hayes" }],
      requiredTraceTags: ["ecg_request"],
      eventSchedule: [{ eventId: "nurse_vitals_change", atSecond: 420, actorId: "nurse_maria_alvarez_v1", tag: "vitals_review" }],
      reviewRubric: [{ rubricId: "urgent_recognition", label: "Urgent recognition", requiredTraceTags: ["ecg_request"] }],
      governance: {
        scoreUseLabel: "formative_local_only",
        syntheticCaseDisclosure: "Synthetic training case for local formative review only.",
        validationStage: "stage_1_expert_reviewed",
        validationLimitations: ["No outcomes validity evidence yet."],
        requiredReviewerRoles: ["clinician", "psychometrician", "legal", "simulation_qa"],
        sourceIds: ["src-step2cs-public-archive"],
        safetyCriticalTraceTags: ["ecg_request"],
        hiddenFactPolicy: {
          learnerView: "redact_hidden_facts",
          disclosureRequiresTrigger: true,
        },
      },
    });

    expect(result.ok).toBe(true);
  });

  it("names each event id used twice, whatever the times, and accepts different ids at one second", () => {
    const actor = { actorId: "patient_robert_hayes_v1", role: "patient", displayName: "Robert Hayes" };
    const later = { ...NURSE_EVENT, atSecond: 600 };
    expect(validateActorCardAsScenario(actor, [NURSE_EVENT, later, later])).toEqual({
      ok: false,
      errors: ['Two scheduled events share the id "nurse_vitals_change". Give each event its own id.'],
    });
    expect(validateActorCardAsScenario(actor, [NURSE_EVENT, { ...NURSE_EVENT, eventId: "nurse_returns" }]).ok).toBe(true);
  });

  it("CH5: an actor placement may state the chair they sit beside (besideActorId)", () => {
    const ok = validateActorCardAsScenario({
      actorId: "mother_a",
      role: "family",
      displayName: "Mother",
      placement: { supportSurface: "chair", besideActorId: "patient_a" },
    });
    expect(ok.ok).toBe(true);
    const wrongType = validateActorCardAsScenario({
      actorId: "mother_a",
      role: "family",
      displayName: "Mother",
      placement: { supportSurface: "chair", besideActorId: 7 },
    });
    expect(wrongType.ok).toBe(false);
  });

  it("rejects summative score-use claims before validation evidence exists", () => {
    const result = validateScenario({
      scenarioId: "overclaimed_station",
      version: 1,
      title: "Overclaimed Station",
      status: "approved",
      review: {
        clinical: "approved",
        psychometric: "approved",
        legal: "approved",
        simulationQa: "approved",
      },
      clinicalObjectives: ["Assess something"],
      actors: [{ actorId: "patient_001", role: "patient", displayName: "Patient" }],
      requiredTraceTags: ["safety_plan"],
      eventSchedule: [],
      reviewRubric: [{ rubricId: "safety", label: "Safety", requiredTraceTags: ["safety_plan"] }],
      governance: {
        scoreUseLabel: "validated_summative",
        syntheticCaseDisclosure: "Synthetic case.",
        validationStage: "stage_1_expert_reviewed",
        validationLimitations: ["No generalizability or consequence evidence yet."],
        requiredReviewerRoles: ["clinician", "psychometrician", "legal", "simulation_qa"],
        sourceIds: ["src-example"],
        safetyCriticalTraceTags: ["safety_plan"],
        hiddenFactPolicy: {
          learnerView: "redact_hidden_facts",
          disclosureRequiresTrigger: true,
        },
      },
    });

    expect(result).toEqual({
      ok: false,
      errors: ["validated summative score use requires stage_3_validated governance evidence"],
    });
  });

  it("rejects blank scenario trace-governance tags", () => {
    const result = validateScenario({
      scenarioId: "blank_trace_tag_station",
      version: 1,
      title: "Blank Trace Tag Station",
      status: "approved",
      review: {
        clinical: "approved",
        psychometric: "approved",
        legal: "approved",
        simulationQa: "approved",
      },
      clinicalObjectives: ["Assess something"],
      actors: [{ actorId: "patient_001", role: "patient", displayName: "Patient" }],
      requiredTraceTags: ["safety_plan", " "],
      eventSchedule: [],
      reviewRubric: [{ rubricId: "safety", label: "Safety", requiredTraceTags: ["safety_plan"] }],
      governance: {
        scoreUseLabel: "formative_local_only",
        syntheticCaseDisclosure: "Synthetic case.",
        validationStage: "stage_1_expert_reviewed",
        validationLimitations: ["No generalizability or consequence evidence yet."],
        requiredReviewerRoles: ["clinician", "psychometrician", "legal", "simulation_qa"],
        sourceIds: ["src-example"],
        safetyCriticalTraceTags: [" "],
        hiddenFactPolicy: {
          learnerView: "redact_hidden_facts",
          disclosureRequiresTrigger: true,
        },
      },
    });

    expect(result).toEqual({
      ok: false,
      errors: [
        "scenario requiredTraceTags cannot contain blank tags",
        "scenario safetyCriticalTraceTags cannot contain blank tags",
      ],
    });
  });

  it("validates asset manifests with license, Quest QA, and optimization targets", () => {
    expect(
      validateAssetManifest({
        assetId: "patient_robert_hayes_character",
        scenarioId: "ed_chest_pain_priority_v1",
        kind: "character",
        displayName: "Robert Hayes patient character",
        description: "Placeholder patient character.",
        requiredForScenario: true,
        targetRuntime: "quest3_webxr",
        provenance: {
          generationMethod: "procedural_placeholder",
          sourceRefs: ["openclinxr-placeholder-mesh"],
          licenseStatus: "approved",
        },
        questQaStatus: {
          status: "placeholder_dev_ready",
          reviewedAt: "2026-05-03T16:15:00.000Z",
          limitations: ["Placeholder asset only."],
        },
        geometryBudget: {
          maxTriangles: 18000,
          maxTextureMegabytes: 24,
          maxDrawCalls: 8,
        },
        pipelineStages: [
          {
            stage: "qa_ready",
            completedAt: "2026-05-03T16:15:00.000Z",
            notes: "Ready for deterministic runtime tests.",
          },
        ],
        tags: ["patient"],
      }).ok,
    ).toBe(true);
  });

  it("rejects asset manifests without license status or optimization targets", () => {
    expect(
      validateAssetManifest({
        assetId: "patient_robert_hayes_character",
        scenarioId: "ed_chest_pain_priority_v1",
        kind: "character",
        displayName: "Robert Hayes patient character",
        description: "Placeholder patient character.",
        requiredForScenario: true,
        targetRuntime: "quest3_webxr",
        provenance: {
          generationMethod: "procedural_placeholder",
          sourceRefs: ["openclinxr-placeholder-mesh"],
        },
        questQaStatus: {
          status: "placeholder_dev_ready",
          reviewedAt: "2026-05-03T16:15:00.000Z",
          limitations: ["Placeholder asset only."],
        },
        pipelineStages: [
          {
            stage: "qa_ready",
            completedAt: "2026-05-03T16:15:00.000Z",
            notes: "Ready for deterministic runtime tests.",
          },
        ],
        tags: ["patient"],
      }).ok,
    ).toBe(false);
  });

  it("rejects asset manifests with whitespace-only provenance and evidence fields", () => {
    const result = validateAssetManifest({
      assetId: " ",
      scenarioId: "ed_chest_pain_priority_v1",
      kind: "character",
      displayName: "Robert Hayes patient character",
      description: "Placeholder patient character.",
      requiredForScenario: true,
      targetRuntime: "quest3_webxr",
      provenance: {
        generationMethod: "procedural_placeholder",
        sourceRefs: ["openclinxr-placeholder-mesh", " "],
        licenseStatus: "approved",
      },
      generationEvidence: {
        generatedHumanRiggingReportId: " ",
      },
      optimizationEvidence: {
        lodTiers: ["lod0", " "],
        textureCompressionFormat: " ",
      },
      questQaStatus: {
        status: "placeholder_dev_ready",
        reviewedAt: "2026-05-03T16:15:00.000Z",
        limitations: ["Placeholder asset only.", " "],
      },
      geometryBudget: {
        maxTriangles: 18000,
        maxTextureMegabytes: 24,
        maxDrawCalls: 8,
      },
      pipelineStages: [
        {
          stage: "qa_ready",
          completedAt: "2026-05-03T16:15:00.000Z",
          notes: " ",
        },
      ],
      tags: ["patient", " "],
    });

    expect(result).toEqual({
      ok: false,
      errors: [
        "asset manifest assetId is required",
        "asset manifest provenance sourceRefs cannot contain blank refs",
        "asset manifest Quest QA limitations cannot contain blank entries",
        "asset manifest pipeline stage notes cannot be blank",
        "asset manifest tags cannot contain blank tags",
        "asset manifest generation evidence fields must be nonblank: generatedHumanRiggingReportId",
        "asset manifest optimization evidence lodTiers cannot contain blank tiers",
        "asset manifest optimization evidence fields must be nonblank: textureCompressionFormat",
      ],
    });
  });

  it("rejects scenario publication without all approval gates", () => {
    const result = validateScenario({
      scenarioId: "draft_station",
      version: 1,
      title: "Draft Station",
      status: "approved",
      review: {
        clinical: "approved",
        psychometric: "draft",
        legal: "approved",
        simulationQa: "approved",
      },
      clinicalObjectives: [],
      actors: [],
      requiredTraceTags: [],
      eventSchedule: [],
      reviewRubric: [],
    });

    expect(result.ok).toBe(false);
  });

  it("rejects trace events without sequence numbers", () => {
    const result = validateTraceEvent({
      stationRunId: "run_001",
      eventType: "station.started",
      occurredAt: "2026-05-03T00:00:00.000Z",
      source: "system",
      payload: {},
    });

    expect(result.ok).toBe(false);
  });

  it("rejects trace events with whitespace-only identity fields", () => {
    expect(validateTraceEvent({
      stationRunId: " ",
      sequence: 0,
      eventType: " ",
      occurredAt: "2026-05-03T00:00:00.000Z",
      atSecond: 0,
      source: " ",
      actorId: " ",
      tag: " ",
      payload: {},
    })).toEqual({
      ok: false,
      errors: [
        "trace event stationRunId is required",
        "trace event eventType is required",
        "trace event source is required",
        "trace event actorId cannot be blank",
        "trace event tag cannot be blank",
      ],
    });
  });

  it("validates durable trace event refs against station run and sequence", () => {
    expect(validateTraceEvent({
      stationRunId: "run_001",
      sequence: 4,
      eventType: "actor.response.generated",
      occurredAt: "2026-05-03T00:00:00.000Z",
      atSecond: 120,
      source: "model-gateway",
      payload: {
        durableEventRef: "durable://station-runs/run_001/events/4",
      },
    })).toEqual({ ok: true });

    expect(validateTraceEvent({
      stationRunId: "run_001",
      sequence: 4,
      eventType: "actor.response.generated",
      occurredAt: "2026-05-03T00:00:00.000Z",
      atSecond: 120,
      source: "model-gateway",
      payload: {
        durableEventRef: "durable://station-runs/other_run/events/4",
      },
    })).toEqual({
      ok: false,
      errors: ["trace event payload durableEventRef must match durable://station-runs/run_001/events/4"],
    });
  });

  it("validates actor cards, patient notes, and review packets", () => {
    const communicationProfile = {
      styleFamily: "satir",
      style: "accuser",
      intensity: 0.65,
      baselineMood: ["frustrated", "wary", "vulnerable"],
      communicativeness: "Open about physical symptoms; guarded about emotional stress.",
      topicsToAvoid: ["dismissal_of_pain"],
      adverseResponse: "Raises voice slightly when feeling dismissed.",
      deescalationTriggers: ["emotion_acknowledged", "clear_next_step"],
      escalationTriggers: ["ignored_emotion", "premature_reassurance"],
      culturalLanguageNotes: ["plain English", "avoid caricature"],
    };

    expect(validateActorCardAsScenario({
      actorId: "nurse_maria_alvarez_v1",
      role: "nurse",
      displayName: "Maria Alvarez",
      communicationProfile: { ...communicationProfile, intensity: 1.5 },
    }).ok).toBe(false);
    expect(validateActorCardAsScenario({
      actorId: "nurse_maria_alvarez_v1",
      role: "nurse",
      displayName: "Maria Alvarez",
      communicationProfile,
    }).ok).toBe(true);
    // Additive optional bodyMechanics: multi-region clinical-touch map (not clinical validity).
    expect(
      validateActorCardAsScenario({
        actorId: "patient_robert_hayes_v1",
        role: "patient",
        displayName: "Robert Hayes",
        bodyMechanics: {
          habitus: "average",
          touchResponses: [
            {
              region: "abdomen_rlq",
              responseKind: "guarding",
              forceThreshold: 0.32,
              emotionEventId: "guard_rlq_v1",
              emotion: "pain",
              responseClip: "openclinxr_role_patient_guard_withdraw_rlq",
              dialogueLine: "Ow— that hurts a lot, please don't push there.",
              traceTag: "clinical_touch_guard_rlq",
            },
            {
              region: "abdomen_ruq",
              responseKind: "guarding",
              forceThreshold: 0.55,
              emotionEventId: "guard_ruq_v1",
              emotion: "concerned",
              responseClip: "openclinxr_role_patient_guard_withdraw_rlq",
              dialogueLine: "A little tender up there.",
              traceTag: "clinical_touch_guard_ruq",
            },
            {
              region: "chest_R",
              responseKind: "guarding",
              forceThreshold: 0.42,
              emotionEventId: "guard_chest_r_v1",
              emotion: "pain",
              responseClip: "openclinxr_role_patient_guard_withdraw_rlq",
              dialogueLine: "That's where the pressure is— careful on that side.",
              traceTag: "clinical_touch_guard_chest_r",
            },
          ],
        },
      }).ok,
    ).toBe(true);
    // Actors without bodyMechanics remain valid (optional field).
    expect(
      validateActorCardAsScenario({
        actorId: "patient_no_touch_v1",
        role: "patient",
        displayName: "No Touch Patient",
      }).ok,
    ).toBe(true);
    expect(validateActorCardAsScenario({ actorId: "neurology_consultant_phone_v1", role: "consultant", displayName: "Neurology Consultant" }).ok).toBe(true);
    expect(validateActorCardAsScenario({ actorId: "remote_interpreter_tablet_v1", role: "interpreter", displayName: "Remote Interpreter" }).ok).toBe(true);
    expect(validateActorCardAsScenario({ actorId: "medical_assistant_jones_v1", role: "medical_assistant", displayName: "Medical Assistant Jones" }).ok).toBe(true);
    expect(validateActorCardAsScenario({ actorId: "respiratory_therapist_ng_v1", role: "respiratory_therapist", displayName: "Respiratory Therapist Ng" }).ok).toBe(true);
    expect(
      validateReviewPacket({
        stationRunId: "run_001",
        scenarioId: "ed_chest_pain_priority_v1",
        observedTraceTags: ["ecg_request"],
        missingRequiredTraceTags: [],
        lateTraceTags: [],
        unsafeEvents: [],
        timeline: [
          {
            sequence: 0,
            atSecond: 0,
            eventType: "station.started",
            source: "system",
            summary: "system station.started",
          },
        ],
        traceQuality: {
          eventCount: 1,
          modelGeneratedEventCount: 0,
          modelFailedEventCount: 0,
          voiceAudioEventCount: 0,
          blockedGuardrailCount: 0,
          unsafeEventCount: 0,
          missingRequiredTraceTagCount: 0,
          hasPatientNote: false,
          hasModelProvenance: false,
        },
        facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "Good escalation." },
      }).ok,
    ).toBe(true);
  });

  it("requires review packets to include replay timeline and trace quality evidence", () => {
    expect(
      validateReviewPacket({
        stationRunId: "run_001",
        scenarioId: "ed_chest_pain_priority_v1",
        observedTraceTags: ["ecg_request"],
        missingRequiredTraceTags: [],
        lateTraceTags: [],
        unsafeEvents: [],
        facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "Missing replay evidence." },
      }).ok,
    ).toBe(false);
  });

  it("requires review-packet patient notes and faculty drafts to match review identity", () => {
    const packet = {
      stationRunId: "run_001",
      scenarioId: "ed_chest_pain_priority_v1",
      observedTraceTags: ["ecg_request"],
      missingRequiredTraceTags: [],
      lateTraceTags: [],
      unsafeEvents: [],
      timeline: [
        {
          sequence: 0,
          atSecond: 0,
          eventType: "station.started",
          source: "system",
          summary: "system station.started",
        },
      ],
      traceQuality: {
        eventCount: 1,
        modelGeneratedEventCount: 0,
        modelFailedEventCount: 0,
        voiceAudioEventCount: 0,
        blockedGuardrailCount: 0,
        unsafeEventCount: 0,
        missingRequiredTraceTagCount: 0,
        hasPatientNote: true,
        hasModelProvenance: false,
      },
      patientNote: {
        stationRunId: "run_002",
        submittedAtSecond: 1260,
        text: "Concern for ACS.",
      },
      facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "Review patient note." },
    };

    expect(validateReviewPacket(packet)).toEqual({
      ok: false,
      errors: ["review packet patient note must belong to the same stationRunId"],
    });
    expect(validateReviewPacket({
      ...packet,
      patientNote: { ...packet.patientNote, stationRunId: "run_001" },
      facultyScoreDraft: { ...packet.facultyScoreDraft, reviewerId: "   " },
    })).toEqual({
      ok: false,
      errors: ["review packet faculty score draft requires reviewer identity"],
    });
    expect(validateReviewPacket({
      ...packet,
      patientNote: { ...packet.patientNote, stationRunId: "run_001", text: " " },
    })).toEqual({
      ok: false,
      errors: ["patient note text is required"],
    });
  });

  it("requires review-packet trace-quality counters to match packet evidence", () => {
    const packet = {
      stationRunId: "run_001",
      scenarioId: "ed_chest_pain_priority_v1",
      observedTraceTags: ["ecg_request"],
      missingRequiredTraceTags: [],
      lateTraceTags: [],
      unsafeEvents: ["unsafe.timeout"],
      timeline: [
        {
          sequence: 0,
          atSecond: 0,
          eventType: "station.started",
          source: "system",
          summary: "system station.started",
        },
      ],
      traceQuality: {
        eventCount: 2,
        modelGeneratedEventCount: 0,
        modelFailedEventCount: 0,
        voiceAudioEventCount: 0,
        blockedGuardrailCount: 0,
        unsafeEventCount: 0,
        missingRequiredTraceTagCount: 1,
        hasPatientNote: true,
        hasModelProvenance: false,
      },
      facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "Review trace quality." },
    };

    expect(validateReviewPacket(packet)).toEqual({
      ok: false,
      errors: [
        "review packet traceQuality.eventCount must match timeline length",
        "review packet traceQuality.unsafeEventCount must match unsafeEvents length",
        "review packet traceQuality.missingRequiredTraceTagCount must match missingRequiredTraceTags length",
        "review packet traceQuality.hasPatientNote must match patientNote presence",
      ],
    });
  });

  it("requires review-packet replay timeline sequence values to be unique", () => {
    expect(validateReviewPacket({
      stationRunId: "run_001",
      scenarioId: "ed_chest_pain_priority_v1",
      observedTraceTags: ["ecg_request"],
      missingRequiredTraceTags: [],
      lateTraceTags: [],
      unsafeEvents: [],
      timeline: [
        {
          sequence: 0,
          atSecond: 0,
          eventType: "station.started",
          source: "system",
          summary: "system station.started",
        },
        {
          sequence: 0,
          atSecond: 5,
          eventType: "learner.order",
          source: "learner",
          tag: "ecg_request",
          summary: "learner order recorded",
        },
      ],
      traceQuality: {
        eventCount: 2,
        modelGeneratedEventCount: 0,
        modelFailedEventCount: 0,
        voiceAudioEventCount: 0,
        blockedGuardrailCount: 0,
        unsafeEventCount: 0,
        missingRequiredTraceTagCount: 0,
        hasPatientNote: false,
        hasModelProvenance: false,
      },
      facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "Review duplicate sequence." },
    })).toEqual({
      ok: false,
      errors: ["review packet timeline sequence values must be unique for deterministic replay"],
    });
  });

  it("requires review-packet provider trace-quality counters to match timeline events", () => {
    const packet = {
      stationRunId: "run_001",
      scenarioId: "ed_chest_pain_priority_v1",
      observedTraceTags: [],
      missingRequiredTraceTags: [],
      lateTraceTags: [],
      unsafeEvents: [],
      timeline: [
        {
          sequence: 0,
          atSecond: 120,
          eventType: "actor.response.generated",
          source: "model-gateway",
          summary: "patient response generated",
        },
        {
          sequence: 1,
          atSecond: 121,
          eventType: "actor.response.failed",
          source: "model-gateway",
          summary: "patient response failed",
        },
        {
          sequence: 2,
          atSecond: 122,
          eventType: "voice.audio.generated",
          source: "voice-gateway",
          summary: "patient voice generated",
        },
      ],
      traceQuality: {
        eventCount: 3,
        modelGeneratedEventCount: 0,
        modelFailedEventCount: 0,
        voiceAudioEventCount: 0,
        blockedGuardrailCount: 0,
        unsafeEventCount: 0,
        missingRequiredTraceTagCount: 0,
        hasPatientNote: false,
        hasModelProvenance: false,
      },
      facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "Review provider evidence." },
    };

    expect(validateReviewPacket(packet)).toEqual({
      ok: false,
      errors: [
        "review packet traceQuality.modelGeneratedEventCount must match actor.response.generated timeline events",
        "review packet traceQuality.modelFailedEventCount must match actor.response.failed timeline events",
        "review packet traceQuality.voiceAudioEventCount must match voice.audio.generated timeline events",
      ],
    });
  });

  it("validates dynamic encounter factory projection artifact slices", () => {
    expect(
      validateDynamicEncounterFactoryProjectionArtifact({
        schemaVersion: "openclinxr.dynamic-encounter-factory-projection-artifact.v1",
        source: "scenario_bank_dynamic_encounter_factory_projection_artifact",
        claimBoundary: "review_gated_factory_metadata_only",
        anchorScenarioId: "ed_chest_pain_priority_v1",
        nextFactoryPlanningScenarioId: "ed_chest_pain_priority_v2",
        nextFactoryPlanningScenarioSelectionMode: "approved_encounter_variant",
        learnerUseBoundary: "activation_ready_only",
        scenarioBankSlice: [
          {
            scenarioId: "ed_chest_pain_priority_v1",
            version: 1,
            title: "ED Chest Pain",
            status: "approved",
            review: {
              clinical: "approved",
              psychometric: "approved",
              legal: "approved",
              simulationQa: "approved",
            },
            clinicalObjectives: ["Recognize chest pain"],
            actors: [{
              actorId: "patient_robert_hayes_v1",
              role: "patient",
              displayName: "Robert Hayes",
              communicationProfile: {
                styleFamily: "satir",
                style: "withdrawn_guarded",
                intensity: 0.55,
                baselineMood: ["anxious"],
                communicativeness: "Anxious, short responses",
                topicsToAvoid: ["premature_reassurance"],
                adverseResponse: "Withdraws",
                deescalationTriggers: ["validation"],
                escalationTriggers: ["silence"],
                culturalLanguageNotes: ["plain language"],
              },
            }],
            requiredTraceTags: ["ecg_request"],
            eventSchedule: [
              {
                eventId: "vitals_change",
                atSecond: 420,
                actorId: "patient_robert_hayes_v1",
                tag: "vitals_review",
              },
            ],
            reviewRubric: [{
              rubricId: "urgent_recognition",
              label: "Urgent recognition",
              requiredTraceTags: ["ecg_request"],
            }],
            governance: {
              scoreUseLabel: "formative_local_only",
              syntheticCaseDisclosure: "Synthetic sample",
              validationStage: "stage_1_expert_reviewed",
              validationLimitations: ["No outcomes validity evidence yet."],
              requiredReviewerRoles: ["clinician", "psychometrician", "legal", "simulation_qa"],
              sourceIds: ["src-step2cs-public-archive"],
              safetyCriticalTraceTags: ["ecg_request"],
              hiddenFactPolicy: {
                learnerView: "redact_hidden_facts",
                disclosureRequiresTrigger: true,
              },
            },
            environment: {
              environmentId: "ed_exam_bay_v1",
              name: "Exam Bay",
              description: "A sample emergency department exam bay setup.",
            },
            equipment: ["ecg machine"],
            assetNeeds: [{
              assetId: "asset_v1",
              assetType: "environment",
              description: "Exam bay environment",
              licenseStatus: "approved",
            }],
          },
        ],
      }).ok,
    ).toBe(true);

    expect(
      validateDynamicEncounterFactoryProjectionArtifact({
        schemaVersion: "openclinxr.dynamic-encounter-factory-projection-artifact.v1",
        source: "scenario_bank_dynamic_encounter_factory_projection_artifact",
        claimBoundary: "review_gated_factory_metadata_only",
        anchorScenarioId: "ed_chest_pain_priority_v1",
        nextFactoryPlanningScenarioSelectionMode: "approved_encounter_variant",
        learnerUseBoundary: "activation_ready_only",
        nextFactoryPlanningScenarioId: "ed_chest_pain_priority_v2",
      }).ok,
    ).toBe(false);
  });

  it("does not allow model provenance to be claimed without model-generated events", () => {
    expect(validateReviewPacket({
      stationRunId: "run_001",
      scenarioId: "ed_chest_pain_priority_v1",
      observedTraceTags: [],
      missingRequiredTraceTags: [],
      lateTraceTags: [],
      unsafeEvents: [],
      timeline: [],
      traceQuality: {
        eventCount: 0,
        modelGeneratedEventCount: 0,
        modelFailedEventCount: 0,
        voiceAudioEventCount: 0,
        blockedGuardrailCount: 0,
        unsafeEventCount: 0,
        missingRequiredTraceTagCount: 0,
        hasPatientNote: false,
        hasModelProvenance: true,
      },
      facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "Review provenance evidence." },
    })).toEqual({
      ok: false,
      errors: ["review packet traceQuality.hasModelProvenance cannot be true without model-generated events"],
    });
  });

  it("accepts provider health with indexed local runtime evidence", () => {
    expect(
      validateProviderHealth({
        providerId: "local-vibevoice",
        status: "blocked",
        blockers: ["runtime_file_generation_only", "real_time_factor_above_1"],
        evidence: {
          evidenceId: "local_voice_runtime_benchmark",
          sourceFile: "docs/openclinxr/local-voice-runtime-benchmark-2026-05-04.json",
          generatedAt: "2026-05-04T15:01:12Z",
          summary: {
            modelId: "microsoft/VibeVoice-Realtime-0.5B",
            realTimeFactor: 5.24,
            approximateFirstSpeechTokenLatencyMs: 9000,
            productionUseAllowed: false,
          },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateProviderHealth({
        providerId: "mock-model",
        status: "ready",
        blockers: ["should_not_ship_with_ready_status"],
      }).ok,
    ).toBe(false);
    expect(
      validateProviderHealth({
        providerId: "   ",
        status: "blocked",
        blockers: ["runtime_not_available"],
      }).ok,
    ).toBe(false);
  });

  it("accepts a valid CaseEmotionPolicy", () => {
    expect(
      validateCaseEmotionPolicy({
        baseline: "neutral",
        upperBound: "anxious",
        lowerBound: "reassured",
        transitions: [
          { from: "neutral", triggeredBy: "learner_dismissive", to: "anxious" },
          { from: "anxious", triggeredBy: "learner_empathetic", to: "concerned" },
        ],
      }).ok,
    ).toBe(true);
  });

  it("rejects a CaseEmotionPolicy with an invalid from emotion", () => {
    expect(
      validateCaseEmotionPolicy({
        baseline: "neutral",
        upperBound: "anxious",
        lowerBound: "reassured",
        transitions: [
          { from: "furious", triggeredBy: "learner_dismissive", to: "anxious" },
        ],
      }).ok,
    ).toBe(false);
  });

  it("rejects a CaseEmotionPolicy with an invalid triggeredBy event kind", () => {
    expect(
      validateCaseEmotionPolicy({
        baseline: "neutral",
        upperBound: "anxious",
        lowerBound: "reassured",
        transitions: [
          { from: "neutral", triggeredBy: "learner_yelling", to: "anxious" },
        ],
      }).ok,
    ).toBe(false);
  });

  it("accepts a ScenarioSchema with a valid emotionPolicy", () => {
    expect(
      validateScenario({
        scenarioId: "ed_chest_pain_priority_v1",
        version: 1,
        title: "ED Chest Pain With Nurse Interruption",
        status: "approved",
        review: {
          clinical: "approved",
          psychometric: "approved",
          legal: "approved",
          simulationQa: "approved",
        },
        clinicalObjectives: ["Recognize possible ACS", "Escalate care"],
        actors: [{ actorId: "patient_robert_hayes_v1", role: "patient", displayName: "Robert Hayes" }],
        requiredTraceTags: ["ecg_request"],
        eventSchedule: [{ eventId: "nurse_vitals_change", atSecond: 420, actorId: "nurse_maria_alvarez_v1", tag: "vitals_review" }],
        reviewRubric: [{ rubricId: "urgent_recognition", label: "Urgent recognition", requiredTraceTags: ["ecg_request"] }],
        governance: {
          scoreUseLabel: "formative_local_only",
          syntheticCaseDisclosure: "Synthetic training case for local formative review only.",
          validationStage: "stage_1_expert_reviewed",
          validationLimitations: ["No outcomes validity evidence yet."],
          requiredReviewerRoles: ["clinician", "psychometrician", "legal", "simulation_qa"],
          sourceIds: ["src-step2cs-public-archive"],
          safetyCriticalTraceTags: ["ecg_request"],
          hiddenFactPolicy: {
            learnerView: "redact_hidden_facts",
            disclosureRequiresTrigger: true,
          },
        },
        emotionPolicy: {
          baseline: "neutral",
          upperBound: "anxious",
          lowerBound: "reassured",
          transitions: [
            { from: "neutral", triggeredBy: "learner_dismissive", to: "anxious" },
            { from: "anxious", triggeredBy: "learner_empathetic", to: "concerned" },
          ],
        },
      }).ok,
    ).toBe(true);
  });

  it("accepts a ScenarioSchema without emotionPolicy (optional field)", () => {
    expect(
      validateScenario({
        scenarioId: "ed_chest_pain_no_emotion_v1",
        version: 1,
        title: "ED Chest Pain Without Emotion Policy",
        status: "approved",
        review: {
          clinical: "approved",
          psychometric: "approved",
          legal: "approved",
          simulationQa: "approved",
        },
        clinicalObjectives: ["Recognize possible ACS"],
        actors: [{ actorId: "patient_robert_hayes_v1", role: "patient", displayName: "Robert Hayes" }],
        requiredTraceTags: ["ecg_request"],
        eventSchedule: [],
        reviewRubric: [],
        governance: {
          scoreUseLabel: "formative_local_only",
          syntheticCaseDisclosure: "Synthetic training case for local formative review only.",
          validationStage: "stage_1_expert_reviewed",
          validationLimitations: ["No outcomes validity evidence yet."],
          requiredReviewerRoles: ["clinician", "psychometrician", "legal", "simulation_qa"],
          sourceIds: ["src-step2cs-public-archive"],
          safetyCriticalTraceTags: ["ecg_request"],
          hiddenFactPolicy: {
            learnerView: "redact_hidden_facts",
            disclosureRequiresTrigger: true,
          },
        },
      }).ok,
    ).toBe(true);
  });
});
