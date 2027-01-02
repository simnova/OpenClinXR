import { Type } from "@sinclair/typebox";
import { ClinicalBlockSchema } from "./clinical-block.js";
import { SceneStartingRequirementSchema } from "./scene-starting-requirement.js";

export const ReviewGateStateSchema = Type.Union([
  Type.Literal("draft"),
  Type.Literal("in_review"),
  Type.Literal("approved"),
  Type.Literal("rejected"),
]);

export const ScenarioStatusSchema = Type.Union([
  Type.Literal("draft"),
  Type.Literal("approved"),
  Type.Literal("retired"),
]);

export const ActorRoleSchema = Type.Union([
  Type.Literal("patient"),
  Type.Literal("family"),
  Type.Literal("nurse"),
  Type.Literal("physician"),
  Type.Literal("consultant"),
  Type.Literal("interpreter"),
  Type.Literal("medical_assistant"),
  Type.Literal("respiratory_therapist"),
  Type.Literal("system"),
]);

export const CommunicationProfileSchema = Type.Object({
  styleFamily: Type.Union([
    Type.Literal("satir"),
    Type.Literal("custom"),
  ]),
  style: Type.Union([
    Type.Literal("congruent"),
    Type.Literal("accuser"),
    Type.Literal("rationalizer"),
    Type.Literal("appeaser"),
    Type.Literal("distractor"),
    Type.Literal("withdrawn_guarded"),
    Type.Literal("angry_family_member"),
    Type.Literal("custom"),
  ]),
  intensity: Type.Number({ minimum: 0, maximum: 1 }),
  baselineMood: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
  communicativeness: Type.String({ minLength: 1 }),
  topicsToAvoid: Type.Array(Type.String({ minLength: 1 })),
  adverseResponse: Type.String({ minLength: 1 }),
  deescalationTriggers: Type.Array(Type.String({ minLength: 1 })),
  escalationTriggers: Type.Array(Type.String({ minLength: 1 })),
  culturalLanguageNotes: Type.Array(Type.String({ minLength: 1 })),
});

/**
 * Body region a physician can touch/examine. Vocabulary mirrors the
 * physics-touch-contract `ComplianceRegion` so the same case config can later
 * drive live physics behind the same interaction trigger.
 */
export const ComplianceRegionSchema = Type.Union([
  Type.Literal("abdomen_ruq"),
  Type.Literal("abdomen_rlq"),
  Type.Literal("abdomen_luq"),
  Type.Literal("abdomen_llq"),
  Type.Literal("abdomen_epigastric"),
  Type.Literal("abdomen_suprapubic"),
  Type.Literal("chest_R"),
  Type.Literal("chest_L"),
  Type.Literal("neck_anterior"),
  Type.Literal("neck_posterior"),
]);

/**
 * Dialogue ranks for EmotionEngine / CaseEmotionPolicy. "pain" is somatic
 * (touch), not a dialogue `to` — see ActorTurnPlanSchema.
 */
export const DialogueEmotionSchema = Type.Union([
  Type.Literal("anxious"),
  Type.Literal("concerned"),
  Type.Literal("reassured"),
  Type.Literal("neutral"),
]);

/** Touch / body-mechanics affect. Not a CaseEmotionPolicy dialogue value. */
export const SomaticEmotionSchema = Type.Literal("pain");

/**
 * Emotions the runtime expression system can transition to
 * (`expressionWeightsForEmotion` in apps/ui-xr/src/main.ts).
 */
export const InteractionEmotionSchema = Type.Union([SomaticEmotionSchema, DialogueEmotionSchema]);

export const EmotionEventKindSchema = Type.Union([
  Type.Literal("learner_empathetic"),
  Type.Literal("learner_dismissive"),
  Type.Literal("learner_interruption"),
  Type.Literal("actor_silence_timeout"),
  Type.Literal("learner_acknowledgement"),
  Type.Literal("learner_clinical_question"),
  Type.Literal("learner_personal_question"),
  Type.Literal("learner_unclassified"),
]);

export const EmotionTransitionRuleSchema = Type.Object({
  from: DialogueEmotionSchema,
  triggeredBy: EmotionEventKindSchema,
  to: DialogueEmotionSchema,
});

export const CaseEmotionPolicySchema = Type.Object({
  baseline: DialogueEmotionSchema,
  upperBound: DialogueEmotionSchema,
  lowerBound: DialogueEmotionSchema,
  transitions: Type.Array(EmotionTransitionRuleSchema),
});

export const ActorTurnPlanSchema = Type.Object({
  planId: Type.String({ minLength: 1 }),
  planVersion: Type.Integer({ minimum: 1 }),
  turnId: Type.String({ minLength: 1 }),
  stationRunId: Type.String({ minLength: 1 }),
  actorId: Type.String({ minLength: 1 }),
  respondingActorId: Type.String({ minLength: 1 }),
  turnIndex: Type.Integer({ minimum: 0 }),
  spokenText: Type.String(),
  spokenTextForTts: Type.String(),
  dialogueEmotionFrom: DialogueEmotionSchema,
  dialogueEmotionTo: DialogueEmotionSchema,
  somaticEmotion: Type.Union([SomaticEmotionSchema, Type.Null()]),
  eventKind: EmotionEventKindSchema,
  eventKindSource: Type.Union([
    Type.Literal("classifier"),
    Type.Literal("touch"),
    Type.Literal("timeout"),
    Type.Literal("barge_in"),
  ]),
  intensityBucket: Type.Union([Type.Literal("low"), Type.Literal("mid"), Type.Literal("high")]),
  ageBand: Type.Union([
    Type.Literal("child"),
    Type.Literal("adolescent"),
    Type.Literal("adult"),
    Type.Literal("adult-parent"),
  ]),
  performancePlanId: Type.String({ minLength: 1 }),
  facePresetId: Type.String({ minLength: 1 }),
  posePresetId: Type.String({ minLength: 1 }),
  gestureClipIds: Type.Array(Type.String({ minLength: 1 })),
  prosody: Type.Object({
    wrapTags: Type.Array(Type.String()),
    inlineTags: Type.Array(Type.String()),
    speed: Type.Number({ minimum: 0.7, maximum: 1.5 }),
    droppedTags: Type.Array(Type.String()),
  }),
  voiceId: Type.String({ minLength: 1 }),
  languageProvenance: Type.Object({
    fallbackUsed: Type.Boolean(),
    providerId: Type.Optional(Type.String()),
  }),
  claimScope: Type.Literal("simulated_actor_behavior"),
  notEvidenceFor: Type.Array(Type.String({ minLength: 1 })),
});

export const ActorTurnExecutionSchema = Type.Object({
  planId: Type.String({ minLength: 1 }),
  turnId: Type.String({ minLength: 1 }),
  interruption: Type.Object({
    kind: Type.Union([Type.Literal("none"), Type.Literal("truncated"), Type.Literal("replaced")]),
  }),
  renderedProsodyTags: Type.Array(Type.String()),
  droppedProsodyTags: Type.Array(Type.String()),
  fallback: Type.Object({
    language: Type.Boolean(),
    tts: Type.Boolean(),
  }),
});

/**
 * Case-driven examinee-touch response for one body region. When the examinee
 * touches `region`, the runtime plays `responseClip`, transitions emotion via
 * `emotionEventId`/`emotion`, speaks `dialogueLine`, and records `traceTag`.
 * `notEvidenceFor` clinical validity — this is interaction behavior, not a finding.
 */
export const TouchResponseSchema = Type.Object({
  region: ComplianceRegionSchema,
  responseKind: Type.Union([
    Type.Literal("guarding"),
    Type.Literal("palpation"),
    Type.Literal("passive_rom"),
    Type.Literal("positioning"),
  ]),
  forceThreshold: Type.Number({ minimum: 0, maximum: 1 }),
  emotionEventId: Type.String({ minLength: 1 }),
  emotion: InteractionEmotionSchema,
  responseClip: Type.String({ minLength: 1 }),
  dialogueLine: Type.String({ minLength: 1 }),
  traceTag: Type.String({ minLength: 1 }),
});

/**
 * Optional per-actor body-mechanics interaction config (additive). Mirrors the
 * physics-touch-contract `PhenotypeBodyMechanics` habitus and supplies the
 * runtime touch-response map. Absence = no touch interactions, so every existing
 * case remains valid without change.
 */
export const BodyMechanicsSchema = Type.Object({
  habitus: Type.Optional(
    Type.Union([Type.Literal("average"), Type.Literal("obese"), Type.Literal("frail")]),
  ),
  touchResponses: Type.Array(TouchResponseSchema),
});

/**
 * Where the faculty says this actor stands or sits. Authored on the case, never inferred.
 *
 * WHY THIS EXISTS. Placement was unauthored on all 14 bank scenarios — no supportSurface,
 * plantXyz, placement, staging, standsAt, sitsOn or position on any actor. The compile graph
 * therefore declared a Placement node family and deliberately emitted nothing, because a
 * lockable node standing for data the case never authored is worse than no node. Meanwhile
 * tools/openclinxr/evidence/inpatient-supine-staging.ts MEASURES staging after the fact,
 * reporting supportKind and supportSource for whatever the pipeline happened to do. This
 * member inverts that: the case states the intent and the evidence tool checks it, rather
 * than the evidence tool being the only record of an implementer's guess.
 *
 * EMPTY IS LEGAL and the bank is deliberately not backfilled. An actor without placement is
 * valid; the Placement node simply does not emit for it. Backfilling the 14 scenarios from
 * the staging report would launder measured guesses into authored intent, which is the thing
 * this member exists to stop.
 */
export const ActorPlacementSchema = Type.Object({
  /** What the actor is on. "none" is an authored decision (standing), not an absent value. */
  supportSurface: Type.Union([
    Type.Literal("stretcher"), Type.Literal("bed"), Type.Literal("exam_table"),
    Type.Literal("chair"),
    Type.Literal("none"),
  ]),
  /** Optional faculty-typed offsets in metres from the support's own origin. */
  plantOffsetMeters: Type.Optional(
    Type.Object({
      x: Type.Number(),
      y: Type.Number(),
      z: Type.Number(),
    }),
  ),
  headingRadians: Type.Optional(Type.Number()),
  /**
   * CH5: when seated on a chair, the actor this person sits beside (by actor
   * id) — e.g. a parent within arm's reach of their child. The layout planner
   * pairs the two chairs side by side; absent, chairs keep their side clear
   * space apart and nothing is inferred.
   */
  besideActorId: Type.Optional(Type.String()),
});

// ActorPhenotypeSchema lives in @shared-schemas-lib/actor-phenotype
// (packages/openclinxr/shared-schemas-lib/actor-phenotype/src/face-phenotype/actor-phenotype.ts):
// this file is at its 500-line zone budget, so the phenotype (with its face keys) moved
// out instead of growing here. Re-exported so existing import sites keep working.
import { ActorPhenotypeSchema } from "@shared-schemas-lib/actor-phenotype";

export { ActorPhenotypeSchema };

/** On-device actor TTS voice ids (mesm-tts, Apache-2.0). The shell wires Heart; the others resolve to Heart with a recorded fallback. */
export const ActorTtsVoiceSchema = Type.Union([
  Type.Literal("heart"),
  Type.Literal("wren"),
  Type.Literal("everly"),
  Type.Literal("hadley"),
  Type.Literal("bryony"),
  Type.Literal("maeve"),
  Type.Literal("miles"),
  Type.Literal("trevor"),
  Type.Literal("edwin"),
  Type.Literal("hugh"),
]);

export const ActorCardSchema = Type.Object({
  actorId: Type.String({ minLength: 1 }),
  role: ActorRoleSchema,
  displayName: Type.String({ minLength: 1 }),
  demeanor: Type.Optional(Type.String()),
  /**
   * Patient cold-open speech for Mock Dialogue / stationContext.initialDialogueText.
   * First-class authored utterance on the patient actor (not scenario root; not learner seeds).
   * Optional in schema so non-patient roles omit it; bank patients are expected to set it.
   * Do not put demeanor here — demeanor is stage direction for emotion, not spoken words.
   */
  openingUtterance: Type.Optional(Type.String({ minLength: 1 })),
  hiddenFacts: Type.Optional(Type.Array(Type.String())),
  communicationProfile: Type.Optional(CommunicationProfileSchema),
  bodyMechanics: Type.Optional(BodyMechanicsSchema),
  phenotype: Type.Optional(ActorPhenotypeSchema),
  placement: Type.Optional(ActorPlacementSchema),
  /** Authored on-device TTS voice for this actor; absent means Heart. */
  ttsVoice: Type.Optional(ActorTtsVoiceSchema),
});

export const EventScheduleEntrySchema = Type.Object({
  eventId: Type.String({ minLength: 1 }),
  atSecond: Type.Integer({ minimum: 0 }),
  actorId: Type.String({ minLength: 1 }),
  tag: Type.String({ minLength: 1 }),
});

export const ExamBlueprintTimingSchema = Type.Object({
  doorwaySeconds: Type.Integer({ minimum: 0 }),
  encounterSeconds: Type.Integer({ minimum: 0 }),
  noteSeconds: Type.Integer({ minimum: 0 }),
  breakSeconds: Type.Optional(Type.Integer({ minimum: 0 })),
  breakAfterStationOrders: Type.Array(Type.Integer({ minimum: 1 })),
});

export const ExamStationSlotSchema = Type.Object({
  slotId: Type.String({ minLength: 1 }),
  order: Type.Integer({ minimum: 1 }),
  label: Type.String({ minLength: 1 }),
  requiredEnvironmentIds: Type.Array(Type.String({ minLength: 1 })),
  requiredTraceTags: Type.Array(Type.String({ minLength: 1 })),
});

export const ExamBlueprintSchema = Type.Object({
  blueprintId: Type.String({ minLength: 1 }),
  title: Type.String({ minLength: 1 }),
  stationSlots: Type.Array(ExamStationSlotSchema, { minItems: 1 }),
  timing: ExamBlueprintTimingSchema,
  requiredTraceTags: Type.Array(Type.String({ minLength: 1 })),
  requiredSafetyCriticalTraceTags: Type.Array(Type.String({ minLength: 1 })),
});

export const ReviewRubricItemSchema = Type.Object({
  rubricId: Type.String({ minLength: 1 }),
  label: Type.String({ minLength: 1 }),
  requiredTraceTags: Type.Array(Type.String({ minLength: 1 })),
});

export const ScoreUseLabelSchema = Type.Union([
  Type.Literal("formative_local_only"),
  Type.Literal("pilot_research_only"),
  Type.Literal("validated_summative"),
]);

export const ValidationStageSchema = Type.Union([
  Type.Literal("stage_0_synthetic_draft"),
  Type.Literal("stage_1_expert_reviewed"),
  Type.Literal("stage_2_pilot_ready"),
  Type.Literal("stage_3_validated"),
]);

export const HiddenFactPolicySchema = Type.Object({
  learnerView: Type.Literal("redact_hidden_facts"),
  disclosureRequiresTrigger: Type.Boolean(),
});

export const ScenarioGovernanceSchema = Type.Object({
  scoreUseLabel: ScoreUseLabelSchema,
  syntheticCaseDisclosure: Type.String({ minLength: 1 }),
  validationStage: ValidationStageSchema,
  validationLimitations: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
  requiredReviewerRoles: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
  sourceIds: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
  safetyCriticalTraceTags: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
  hiddenFactPolicy: HiddenFactPolicySchema,
});

export const EnvironmentSchema = Type.Object({
  environmentId: Type.String({ minLength: 1 }),
  name: Type.String({ minLength: 1 }),
  description: Type.String({ minLength: 1 }),
  infinigenSeed: Type.Optional(Type.String({ minLength: 1 })),
});

export const AssetKindSchema = Type.Union([
  Type.Literal("character"),
  Type.Literal("environment"),
  Type.Literal("equipment"),
  Type.Literal("prop"),
  Type.Literal("texture"),
  Type.Literal("audio"),
]);

export const AssetNeedSchema = Type.Object({
  assetId: Type.String({ minLength: 1 }),
  assetType: AssetKindSchema,
  description: Type.String({ minLength: 1 }),
  licenseStatus: Type.String({ minLength: 1 }),
});


export const AssetManifestSchema = Type.Object({
  assetId: Type.String({ minLength: 1 }),
  scenarioId: Type.String({ minLength: 1 }),
  kind: AssetKindSchema,
  displayName: Type.String({ minLength: 1 }),
  description: Type.String({ minLength: 1 }),
  requiredForScenario: Type.Boolean(),
  targetRuntime: Type.Union([
    Type.Literal("quest3_webxr"),
    Type.Literal("desktop_webxr"),
  ]),
  provenance: Type.Object({
    generationMethod: Type.Union([
      Type.Literal("procedural_placeholder"),
      Type.Literal("makehuman2"),
      Type.Literal("anny"),
      Type.Literal("stablegen"),
      Type.Literal("smplitex"),
      Type.Literal("manual_modeling"),
    ]),
    sourceRefs: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
    licenseStatus: Type.Union([
      Type.Literal("approved"),
      Type.Literal("permissive_review_required"),
      Type.Literal("copyleft_blocked"),
      Type.Literal("unknown"),
    ]),
  }),
  generationEvidence: Type.Optional(Type.Object({
    generatedHumanRiggingReportId: Type.Optional(Type.String({ minLength: 1 })),
    skinClothingProvenanceId: Type.Optional(Type.String({ minLength: 1 })),
    medicalEquipmentLibraryRecordId: Type.Optional(Type.String({ minLength: 1 })),
    animationRetargetingReportId: Type.Optional(Type.String({ minLength: 1 })),
  })),
  optimizationEvidence: Type.Optional(Type.Object({
    lodTiers: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
    textureCompressionFormat: Type.Optional(Type.String({ minLength: 1 })),
    textureBudgetReportId: Type.Optional(Type.String({ minLength: 1 })),
    colliderSimplificationReportId: Type.Optional(Type.String({ minLength: 1 })),
  })),
  questQaStatus: Type.Object({
    status: Type.Union([
      Type.Literal("not_reviewed"),
      Type.Literal("placeholder_dev_ready"),
      Type.Literal("sim_qa_ready"),
      Type.Literal("failed"),
    ]),
    reviewedAt: Type.String({ format: "date-time" }),
    limitations: Type.Array(Type.String({ minLength: 1 })),
  }),
  geometryBudget: Type.Object({
    maxTriangles: Type.Integer({ minimum: 1 }),
    maxTextureMegabytes: Type.Number({ minimum: 0 }),
    maxDrawCalls: Type.Integer({ minimum: 1 }),
  }),
  pipelineStages: Type.Array(Type.Object({
    stage: Type.Union([
      Type.Literal("requested"),
      Type.Literal("source_reviewed"),
      Type.Literal("mesh_generated"),
      Type.Literal("rigged"),
      Type.Literal("optimized"),
      Type.Literal("qa_ready"),
    ]),
    completedAt: Type.String({ format: "date-time" }),
    notes: Type.String({ minLength: 1 }),
  }), { minItems: 1 }),
  tags: Type.Array(Type.String({ minLength: 1 })),
});

/**
 * F1: station picks the case itself does not hold. One pick fills one
 * station param for one target (an actorId, or "room"); `source` records
 * where the value came from and `kept` locks it against later drafts.
 * Values are scalars only. A pick never repeats a value the case already
 * holds (phenotype, environment, equipment) — validateScenario refuses it.
 */
export const FactoryRecipePickSchema = Type.Object({
  targetId: Type.String({ minLength: 1 }),
  stepId: Type.String({ minLength: 1 }),
  param: Type.String({ minLength: 1 }),
  value: Type.Union([Type.String(), Type.Number(), Type.Boolean()]),
  source: Type.Union([Type.Literal("case"), Type.Literal("ai"), Type.Literal("person")]),
  kept: Type.Boolean(),
});

/**
 * F2: one recorded AI draft run. `picks` are the model's picks exactly as
 * validated (targetId/stepId/param/value); replaying the case needs no
 * model because the picks themselves live in `factoryRecipe.picks`.
 */
export const FactoryRecipeDraftPickSchema = Type.Object({
  targetId: Type.String({ minLength: 1 }),
  stepId: Type.String({ minLength: 1 }),
  param: Type.String({ minLength: 1 }),
  value: Type.Union([Type.String(), Type.Number(), Type.Boolean()]),
});

export const FactoryRecipeDraftSchema = Type.Object({
  seed: Type.String({ minLength: 1 }),
  model: Type.String({ minLength: 1 }),
  templateVersion: Type.String({ minLength: 1 }),
  inputIdentity: Type.String({ minLength: 1 }),
  catalogIdentity: Type.String({ minLength: 1 }),
  picks: Type.Array(FactoryRecipeDraftPickSchema),
});

export const FactoryRecipeSchema = Type.Object({
  version: Type.Integer({ minimum: 1 }),
  picks: Type.Array(FactoryRecipePickSchema),
  drafts: Type.Optional(Type.Array(FactoryRecipeDraftSchema)),
});

export const SceneEquipmentDecisionsSchema = Type.Object({
  /** Catalogue equipment ids this case has decided against. Empty is legal and means "no refusals". */
  intentionallyAbsentEquipmentIds: Type.Array(Type.String({ minLength: 1 })),
  /** Realized copy count per catalogue equipment id. Absent means one copy. */
  copies: Type.Optional(Type.Record(Type.String(), Type.Integer({ minimum: 1 }))),
});

export const ScenarioSchema = Type.Object({
  scenarioId: Type.String({ minLength: 1 }),
  version: Type.Integer({ minimum: 1 }),
  title: Type.String({ minLength: 1 }),
  status: ScenarioStatusSchema,
  review: Type.Object({
    clinical: ReviewGateStateSchema,
    psychometric: ReviewGateStateSchema,
    legal: ReviewGateStateSchema,
    simulationQa: ReviewGateStateSchema,
  }),
  clinicalObjectives: Type.Array(Type.String({ minLength: 1 })),
  actors: Type.Array(ActorCardSchema),
  requiredTraceTags: Type.Array(Type.String({ minLength: 1 })),
  eventSchedule: Type.Array(EventScheduleEntrySchema),
  reviewRubric: Type.Array(ReviewRubricItemSchema),
  governance: ScenarioGovernanceSchema,
  environment: Type.Optional(EnvironmentSchema),
  equipment: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
  assetNeeds: Type.Optional(Type.Array(AssetNeedSchema)),
  emotionPolicy: Type.Optional(CaseEmotionPolicySchema),
  equipmentDecisions: Type.Optional(SceneEquipmentDecisionsSchema),
  fixtureSlotPlacements: Type.Optional(
    Type.Record(
      Type.String({ minLength: 1 }),
      Type.Object({
        x: Type.Number(),
        y: Type.Number(),
        z: Type.Number(),
      }),
    ),
  ),
  startingRequirements: Type.Optional(Type.Array(SceneStartingRequirementSchema)),
  /** Faculty-only replies reviewed with this case version. The room validates them against the cast at boot. */
  dialogue: Type.Optional(Type.Object({
    seeds: Type.Array(Type.Object({
      seedId: Type.String({ minLength: 1 }),
      actorId: Type.String({ minLength: 1 }),
      expectedTraceTags: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
      utterancePhrases: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
      safetyExpectation: Type.Literal("responds_from_visible_facts"),
      caption: Type.String({ pattern: "\\S" }),
    }, { additionalProperties: false })),
    utteranceFallback: Type.Optional(Type.Object({
      line: Type.String({ pattern: "\\S" }),
      minSpeechConfidence: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
    })),
  })),
  /** Clinician-authored clinical content (U6). Faculty-only; absence means not written yet. */
  clinical: Type.Optional(ClinicalBlockSchema),
  /** F1: station picks the case does not hold. Authoring record only — never in a learner view. Absence means no picks. */
  factoryRecipe: Type.Optional(FactoryRecipeSchema),
});
