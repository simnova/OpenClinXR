/**
 * Dialogue seed preview client — the landed preview-route transport and
 * response validation shared by the authoring panel. Split from the panel
 * component so the panel and tests reach the preview contract through this
 * module's published surface.
 */

type DialogueFetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ json: () => Promise<unknown> }>;

/** Transport options for the dialogue catalog preview POST (base URL, fetch, auth). */
export type DialogueCatalogPreviewOptions = {
  baseUrl?: string;
  fetch?: DialogueFetchLike;
  accessToken?: string;
  getAccessToken?: () => string | undefined | Promise<string | undefined>;
};

const AUTHORED_LOCAL_FIXTURE_PROVIDER_ID = "authored-local-fixture" as const;
export const ACTOR_TURN_PLAN_CLAIM_SCOPE = "simulated_actor_behavior" as const;
const DIALOGUE_SEED_AUTHORING_PREVIEW_PATH = "/internal/authored-dialogue-catalogs/preview";
const DIALOGUE_SEED_AUTHORING_CLAIM_BOUNDARY =
  "authored_dialogue_catalog_preview_not_live_provider" as const;
export const REQUIRED_NOT_EVIDENCE_FOR = [
  "live_provider_readiness",
  "clinical_validity",
  "exam_equivalence",
] as const;

export type DialogueSafetyExpectation = "responds_from_visible_facts" | "blocks_hidden_truth_probe";
export type DialogueEmotion = "anxious" | "concerned" | "reassured" | "neutral";

export type DialogueSeedActor = {
  actorId: string;
  displayName: string;
  role: string;
  age?: number;
  communicationIntensity?: number;
  hiddenFacts?: readonly string[];
};

export type AuthoredDialogueSeedDraft = {
  seedId: string;
  actorId: string;
  turnIndex: number;
  learnerUtterance: string;
  visibleFacts: readonly string[];
  hiddenFactCanaries: readonly string[];
  safetyExpectation: DialogueSafetyExpectation;
  spokenText?: string;
  affect?: DialogueEmotion;
  /** Tag that unlocks this line in the run; absent = never locked. */
  lockedUntilTag?: string;
  /** Trace tags speaking this line records, when the draft carries them (lock validation reads them). */
  expectedTraceTags?: readonly string[];
};

export type DialogueSeedDisclosurePolicy = {
  learnerView: string;
  disclosureRequiresTrigger: boolean;
};

export type FrozenActorTurnPlanPreview = {
  planId: string;
  planVersion: number;
  turnId: string;
  stationRunId: string;
  actorId: string;
  respondingActorId: string;
  turnIndex: number;
  spokenText: string;
  spokenTextForTts: string;
  dialogueEmotionFrom: DialogueEmotion;
  dialogueEmotionTo: DialogueEmotion;
  somaticEmotion: null;
  eventKind: string;
  eventKindSource: string;
  intensityBucket: "low" | "mid" | "high";
  ageBand: "child" | "adolescent" | "adult" | "adult-parent";
  performancePlanId: string;
  facePresetId: string;
  posePresetId: string;
  gestureClipIds: string[];
  prosody: { wrapTags: string[]; inlineTags: string[]; speed: number; droppedTags: string[] };
  voiceId: string;
  languageProvenance: { fallbackUsed: boolean; providerId: typeof AUTHORED_LOCAL_FIXTURE_PROVIDER_ID };
  claimScope: typeof ACTOR_TURN_PLAN_CLAIM_SCOPE;
  notEvidenceFor: string[];
};

export type DialogueSeedFailureCode =
  | "ambiguous_dialogue_seed"
  | "hidden_fact_leakage"
  | "unknown_actor"
  | "no_matching_dialogue_seed"
  | "fabricated_provider_claim"
  | "unknown_scenario"
  | "forbidden"
  | "invalid_body";

export type DialogueSeedFailure = {
  code: DialogueSeedFailureCode;
  seedId?: string;
  detail: string;
};

export type DialogueSeedPublicationGate = {
  canPublish: boolean;
  liveProviderEnabled: false;
  failures: DialogueSeedFailure[];
  previews: FrozenActorTurnPlanPreview[];
};

export type DialogueSeedAuthoringPreviewRequest = {
  scenarioId: string;
  version: number;
  actors: readonly DialogueSeedActor[];
  seeds: readonly AuthoredDialogueSeedDraft[];
  request: {
    actorId: string;
    learnerUtterance: string;
    turnIndex: number;
    stationRunId?: string;
    claimLiveProvider?: boolean;
    providerId?: string;
  };
};

export type DialogueSeedAuthoringPreviewSuccess = {
  ok: true;
  preview: FrozenActorTurnPlanPreview;
  catalog: {
    scenarioId: string;
    version: number;
    actorIds: string[];
    seedIds: string[];
  };
  liveProviderEnabled: false;
  providerExecutionAllowed: false;
  claimBoundary: typeof DIALOGUE_SEED_AUTHORING_CLAIM_BOUNDARY;
};

export type DialogueSeedAuthoringPreviewFailure = {
  ok: false;
  error: DialogueSeedFailureCode;
  reason: string;
};

export type DialogueSeedAuthoringPreviewResult =
  | DialogueSeedAuthoringPreviewSuccess
  | DialogueSeedAuthoringPreviewFailure;

export type DialogueSeedCatalogPreviewFn = (
  input: DialogueSeedAuthoringPreviewRequest,
) => Promise<DialogueSeedAuthoringPreviewResult>;

export async function previewAuthoredDialogueCatalog(
  input: DialogueSeedAuthoringPreviewRequest,
  options: DialogueCatalogPreviewOptions = {},
): Promise<DialogueSeedAuthoringPreviewResult> {
  const baseUrl = (options.baseUrl ?? "").replace(/\/$/, "");
  const fetcher = (options.fetch ?? fetch) as DialogueFetchLike;
  const token = options.getAccessToken ? await options.getAccessToken() : options.accessToken;
  const authHeaders: Record<string, string> =
    typeof token === "string" && token.trim().length > 0
      ? { authorization: `Bearer ${token.trim()}` }
      : {};
  const url = `${baseUrl}${DIALOGUE_SEED_AUTHORING_PREVIEW_PATH}`;
  const response = await fetcher(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders },
    body: JSON.stringify({
      scenarioId: input.scenarioId,
      version: input.version,
      actors: input.actors.map(actorToCatalogPayload),
      seeds: input.seeds.map((seed) => seedToCatalogPayload(seed, input.actors)),
      request: input.request,
    }),
  });
  const json = await response.json().catch(() => ({}));
  return validateAuthoredDialoguePreviewResponse(json, input);
}

export function validateAuthoredDialoguePreviewResponse(
  json: unknown,
  input: DialogueSeedAuthoringPreviewRequest,
): DialogueSeedAuthoringPreviewResult {
  if (!isRecord(json)) {
    return invalidBody("preview_response_object_required");
  }
  if (json["ok"] !== true) {
    const error = typeof json["error"] === "string" ? json["error"] : "invalid_body";
    const reason = typeof json["reason"] === "string" ? json["reason"] : "dialogue_preview_failed";
    return {
      ok: false,
      error: isFailureCode(error) ? error : "invalid_body",
      reason,
    };
  }
  const mismatch = previewSuccessMismatch(json, input);
  if (mismatch) {
    return invalidBody(mismatch);
  }
  return json as DialogueSeedAuthoringPreviewSuccess;
}


function previewSuccessMismatch(
  json: Record<string, unknown>,
  input: DialogueSeedAuthoringPreviewRequest,
): string | undefined {
  if (json["liveProviderEnabled"] !== false) {
    return "live_provider_must_be_disabled";
  }
  if (json["providerExecutionAllowed"] !== false) {
    return "provider_execution_must_be_disabled";
  }
  if (json["claimBoundary"] !== DIALOGUE_SEED_AUTHORING_CLAIM_BOUNDARY) {
    return "claim_boundary_mismatch";
  }
  const catalog = json["catalog"];
  if (!isRecord(catalog)) {
    return "catalog_object_required";
  }
  if (catalog["scenarioId"] !== input.scenarioId) {
    return "catalog_scenario_mismatch";
  }
  if (catalog["version"] !== input.version) {
    return "catalog_version_mismatch";
  }
  const actorIds = stringArray(catalog["actorIds"]);
  const seedIds = stringArray(catalog["seedIds"]);
  if (!actorIds || !seedIds) {
    return "catalog_membership_required";
  }
  if (!actorIds.includes(input.request.actorId)) {
    return "requested_actor_not_in_catalog";
  }
  if (!input.actors.some((actor) => actor.actorId === input.request.actorId)) {
    return "requested_actor_not_in_catalog";
  }
  const requestedSeed = input.seeds.find((seed) =>
    seed.actorId === input.request.actorId
    && seed.learnerUtterance === input.request.learnerUtterance
    && seed.turnIndex === input.request.turnIndex
  );
  if (!requestedSeed || !seedIds.includes(requestedSeed.seedId)) {
    return "requested_seed_not_in_catalog";
  }
  const preview = json["preview"];
  if (!isRecord(preview)) {
    return "preview_object_required";
  }
  const identityFields = [
    "planId",
    "turnId",
    "stationRunId",
    "actorId",
    "respondingActorId",
    "spokenText",
    "spokenTextForTts",
    "voiceId",
    "performancePlanId",
  ] as const;
  for (const field of identityFields) {
    if (!nonblank(preview[field])) {
      return "preview_identity_blank";
    }
  }
  if (preview["actorId"] !== input.request.actorId || preview["respondingActorId"] !== input.request.actorId) {
    return "preview_actor_mismatch";
  }
  if (preview["turnIndex"] !== input.request.turnIndex) {
    return "preview_turn_mismatch";
  }
  if (preview["claimScope"] !== ACTOR_TURN_PLAN_CLAIM_SCOPE) {
    return "preview_claim_scope_mismatch";
  }
  const provenance = preview["languageProvenance"];
  if (!isRecord(provenance) || provenance["providerId"] !== AUTHORED_LOCAL_FIXTURE_PROVIDER_ID) {
    return "preview_provider_mismatch";
  }
  if (typeof provenance["fallbackUsed"] !== "boolean") {
    return "preview_identity_blank";
  }
  const notEvidenceFor = stringArray(preview["notEvidenceFor"]);
  if (!notEvidenceFor || REQUIRED_NOT_EVIDENCE_FOR.some((flag) => !notEvidenceFor.includes(flag))) {
    return "preview_not_evidence_for_mismatch";
  }
  return undefined;
}

function invalidBody(reason: string): DialogueSeedAuthoringPreviewFailure {
  return { ok: false, error: "invalid_body", reason };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    return undefined;
  }
  return value;
}

export function actorToCatalogPayload(actor: DialogueSeedActor): DialogueSeedActor {
  return {
    actorId: actor.actorId,
    displayName: actor.displayName,
    role: actor.role,
    ...(typeof actor.age === "number" ? { age: actor.age } : {}),
    ...(typeof actor.communicationIntensity === "number"
      ? { communicationIntensity: actor.communicationIntensity }
      : {}),
  };
}

export function seedToCatalogPayload(
  seed: AuthoredDialogueSeedDraft,
  actors: readonly DialogueSeedActor[],
): AuthoredDialogueSeedDraft {
  const actor = actors.find((entry) => entry.actorId === seed.actorId);
  const canaries = uniqueStrings([...(seed.hiddenFactCanaries ?? []), ...(actor?.hiddenFacts ?? [])]);
  return {
    seedId: seed.seedId,
    actorId: seed.actorId,
    turnIndex: seed.turnIndex,
    learnerUtterance: seed.learnerUtterance,
    visibleFacts: [...seed.visibleFacts],
    hiddenFactCanaries: canaries,
    safetyExpectation: seed.safetyExpectation,
    ...(seed.spokenText !== undefined ? { spokenText: seed.spokenText } : {}),
    ...(seed.affect !== undefined ? { affect: seed.affect } : {}),
    ...(seed.lockedUntilTag !== undefined ? { lockedUntilTag: seed.lockedUntilTag } : {}),
    ...(seed.expectedTraceTags !== undefined ? { expectedTraceTags: [...seed.expectedTraceTags] } : {}),
  };
}

function isFailureCode(value: string): value is DialogueSeedFailureCode {
  return (
    value === "ambiguous_dialogue_seed"
    || value === "hidden_fact_leakage"
    || value === "unknown_actor"
    || value === "no_matching_dialogue_seed"
    || value === "fabricated_provider_claim"
    || value === "unknown_scenario"
    || value === "forbidden"
    || value === "invalid_body"
  );
}

export function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter((value) => value.length > 0))];
}
