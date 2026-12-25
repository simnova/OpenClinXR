/**
 * F4 — client resolution of a case's built bundle for play.
 *
 * The server (`GET /scenarios/:id/built-bundle`) answers one of:
 * - `built`: slot URLs for the case's own person/LOD/hair/room/equipment,
 *   every file hash-checked against the G1 bundle's recorded hashes.
 * - `refused` / `refused_preview`: a plain refusal naming what to do
 *   ("Build the patient and room"). Learners never fall back to a shipped
 *   person, hair or room; a faculty preview may open the room with the
 *   message on screen.
 * - `shipped`: a bank case — today's shipped cast/room behaviour, unchanged.
 *
 * `synthesizeLearnerBundleFromBuiltBundle` turns a built manifest into the
 * LearnerRuntimeAssetBundle the station staging already consumes, with every
 * asset URL pointing at a bundle slot (provenanceRefs carry the LOD catalog
 * and hair index/groom URLs for the loader). Shipped GLB names never appear.
 */
import type {
  EncounterRuntimeActorAsset,
  EncounterRuntimeAsset,
  LearnerRuntimeAssetBundle,
} from "@openclinxr/asset-registry/runtime-bundles";
import type { EncounterRuntimeSceneManifest } from "@openclinxr/asset-registry/runtime-bundles";

export type BuiltBundleActorManifest = {
  actorId: string;
  role?: string | undefined;
  glb: string;
  lodCatalog?: string | undefined;
  hairIndex?: string | undefined;
  hairGroom?: string | undefined;
  hairManifest?: string | undefined;
  sha256?: { glb?: string | undefined } | undefined;
};

export type BuiltBundleManifestBody =
  | {
      play: "built";
      bundleIdentity: string;
      version?: number | undefined;
      actors: BuiltBundleActorManifest[];
      room: { glb: string; rig?: string | undefined } | null;
      equipment: Array<{ equipmentId: string; glb: string }>;
    }
  | { play: "shipped" }
  | { play: "refused"; reason?: string | undefined; error?: string | undefined; message?: string | undefined }
  | {
      play: "refused_preview";
      reason?: string | undefined;
      message?: string | undefined;
      error?: string | undefined;
      bundleIdentity?: string | undefined;
      actors?: Array<{ actorId: string; role?: string | undefined; ok?: boolean | undefined }> | undefined;
      room?: unknown;
      equipment?: unknown;
    };

export type BuiltBundlePlay =
  | { kind: "shipped" }
  | { kind: "refused"; reason: string; message: string }
  | {
      kind: "built";
      bundleIdentity: string;
      version: number;
      actors: Array<{
        actorId: string;
        role: string;
        glb: string;
        lodCatalog?: string | undefined;
        hairIndex?: string | undefined;
        hairGroom?: string | undefined;
        hairManifest?: string | undefined;
        glbSha256?: string | undefined;
      }>;
      room: { glb: string; rig?: string | undefined };
      equipment: Array<{ equipmentId: string; glb: string }>;
    };

const REFUSAL_FALLBACK =
  "This case has no built patient and room yet. Build the patient and room, then it can be played.";

function absolutize(url: string, apiBaseUrl: string): string {
  if (/^https?:\/\//u.test(url)) return url;
  return `${apiBaseUrl.replace(/\/$/u, "")}${url.startsWith("/") ? url : `/${url}`}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Fold a server built-bundle answer into the client's play decision. */
export function resolveBuiltBundlePlay(
  body: unknown,
  input: { apiBaseUrl: string; caseId: string },
): BuiltBundlePlay {
  if (!isRecord(body) || typeof body["play"] !== "string") {
    // A learner refusal arrives as a plain 409 {error, reason} with no play
    // field — its words are the refusal, verbatim.
    if (isRecord(body) && typeof body["error"] === "string" && body["error"].length > 0) {
      return {
        kind: "refused",
        reason: typeof body["reason"] === "string" ? body["reason"] : "damaged_bundle",
        message: body["error"],
      };
    }
    return { kind: "refused", reason: "damaged_bundle", message: REFUSAL_FALLBACK };
  }
  if (body["play"] === "shipped") return { kind: "shipped" };
  if (body["play"] === "refused" || body["play"] === "refused_preview") {
    const message =
      (typeof body["message"] === "string" && body["message"]) ||
      (typeof body["error"] === "string" && body["error"]) ||
      REFUSAL_FALLBACK;
    return {
      kind: "refused",
      reason: typeof body["reason"] === "string" ? body["reason"] : "missing_bundle",
      message,
    };
  }
  if (body["play"] !== "built" || !Array.isArray(body["actors"]) || typeof body["bundleIdentity"] !== "string") {
    return { kind: "refused", reason: "damaged_bundle", message: REFUSAL_FALLBACK };
  }
  type PlayActor = Extract<BuiltBundlePlay, { kind: "built" }>["actors"][number];
  const actors: PlayActor[] = body["actors"]
    .filter(isRecord)
    .filter((a) => typeof a["actorId"] === "string" && typeof a["glb"] === "string")
    .map((a): PlayActor => ({
      actorId: a["actorId"] as string,
      role: typeof a["role"] === "string" ? a["role"] : "other",
      glb: absolutize(a["glb"] as string, input.apiBaseUrl),
      ...(typeof a["lodCatalog"] === "string" ? { lodCatalog: absolutize(a["lodCatalog"], input.apiBaseUrl) } : {}),
      ...(typeof a["hairIndex"] === "string" ? { hairIndex: absolutize(a["hairIndex"], input.apiBaseUrl) } : {}),
      ...(typeof a["hairGroom"] === "string" ? { hairGroom: absolutize(a["hairGroom"], input.apiBaseUrl) } : {}),
      ...(typeof a["hairManifest"] === "string" ? { hairManifest: absolutize(a["hairManifest"], input.apiBaseUrl) } : {}),
      ...(isRecord(a["sha256"]) && typeof a["sha256"]["glb"] === "string" ? { glbSha256: a["sha256"]["glb"] } : {}),
    }));
  const room = isRecord(body["room"]) && typeof body["room"]["glb"] === "string" ? body["room"] : null;
  if (actors.length === 0 || room === null) {
    return { kind: "refused", reason: "damaged_bundle", message: REFUSAL_FALLBACK };
  }
  const equipment = (Array.isArray(body["equipment"]) ? body["equipment"] : [])
    .filter(isRecord)
    .filter((e) => typeof e["equipmentId"] === "string" && typeof e["glb"] === "string")
    .map((e) => ({ equipmentId: e["equipmentId"] as string, glb: absolutize(e["glb"] as string, input.apiBaseUrl) }));
  return {
    kind: "built",
    bundleIdentity: body["bundleIdentity"],
    version: typeof body["version"] === "number" ? body["version"] : 1,
    actors,
    room: {
      glb: absolutize(room["glb"] as string, input.apiBaseUrl),
      ...(typeof room["rig"] === "string" ? { rig: absolutize(room["rig"], input.apiBaseUrl) } : {}),
    },
    equipment,
  };
}

/**
 * Fetch the built-bundle answer for an authored case and fold it into a play
 * decision. A fetch/parse failure is a refusal (missing bundle), never a
 * silent fall-back to shipped stand-ins.
 */
export async function fetchBuiltBundlePlay(input: {
  apiBaseUrl: string;
  scenarioId: string;
  facultyPreview: boolean;
  fetchFn?: typeof fetch | undefined;
}): Promise<BuiltBundlePlay> {
  const fetcher = input.fetchFn ?? globalThis.fetch;
  const url = `${input.apiBaseUrl.replace(/\/$/u, "")}/scenarios/${encodeURIComponent(input.scenarioId)}/built-bundle${input.facultyPreview ? "?preview=faculty" : ""}`;
  try {
    const response = await fetcher(url, { cache: "no-store" });
    const body: unknown = await response.json().catch(() => undefined);
    return resolveBuiltBundlePlay(body, { apiBaseUrl: input.apiBaseUrl, caseId: input.scenarioId });
  } catch {
    return { kind: "refused", reason: "missing_bundle", message: REFUSAL_FALLBACK };
  }
}

/** Paint a refused bundle's plain message into the room page (F4). */
export function paintBuiltBundleRefusal(
  documentRef: Document,
  message: string,
  learner: boolean,
): void {
  const messageEl = documentRef.querySelector<HTMLElement>("#explicit-case-message");
  if (messageEl) messageEl.textContent = message;
  if (learner) {
    const dialogueEl = documentRef.querySelector<HTMLElement>("#dialogue-line");
    if (dialogueEl) dialogueEl.textContent = message;
  }
}

export function builtBundleActorFor(
  play: Extract<BuiltBundlePlay, { kind: "built" }>,
  actorId: string,
): Extract<BuiltBundlePlay, { kind: "built" }>["actors"][number] | undefined {
  return play.actors.find((a) => a.actorId === actorId);
}

export function builtBundleGlbUrlForActor(play: BuiltBundlePlay, actorId: string): string | undefined {
  return play.kind === "built" ? builtBundleActorFor(play, actorId)?.glb : undefined;
}

const NOT_EVIDENCE_FOR = [
  "production_asset_readiness",
  "quest_readiness",
  "clinical_validity",
  "scoring_validity",
] as const;

const ACTOR_ROLES = new Set([
  "patient", "nurse", "spouse", "family", "family_member", "parent", "consultant",
  "physician", "interpreter", "respiratory_therapist", "nurse_observer", "other",
]);

function bundleAsset(input: {
  assetId: string;
  kind: EncounterRuntimeAsset["kind"];
  displayName: string;
  url: string;
  slotName: string;
  provenanceRefs: string[];
  sha256?: string | undefined;
}): EncounterRuntimeAsset {
  return {
    assetId: input.assetId,
    version: "built-bundle-v1",
    kind: input.kind,
    displayName: input.displayName,
    scenarioAssetId: input.assetId,
    blob: {
      storeKind: "app_public_fixture",
      containerName: "built-bundle",
      blobName: input.slotName,
      ...(input.sha256 !== undefined ? { contentHash: input.sha256 } : {}),
      url: input.url,
    },
    reviewStatus: "approved_for_local_runtime",
    provenanceRefs: input.provenanceRefs,
    notEvidenceFor: [...NOT_EVIDENCE_FOR],
  };
}

function slotNameOf(url: string): string {
  return url.split(/[?#]/u, 1)[0]?.split("/").at(-1) ?? "built-file";
}

/**
 * Build the learner runtime bundle for a built case from its play manifest.
 * Station context lines come from the resolved authored case (the caller
 * passes the explicit-case station context), never from shipped fixtures.
 */
export function synthesizeLearnerBundleFromBuiltBundle(
  play: Extract<BuiltBundlePlay, { kind: "built" }>,
  input: {
    scenarioId: string;
    version: number;
    environmentId: string;
    stationId: string;
    stationContext?: EncounterRuntimeSceneManifest["stationContext"] | undefined;
  },
): LearnerRuntimeAssetBundle {
  const actors: EncounterRuntimeActorAsset[] = play.actors.map((actor, index) => {
    const provenanceRefs = [`built-bundle:${play.bundleIdentity}`];
    if (actor.lodCatalog !== undefined) provenanceRefs.push(`built-bundle-lod:${actor.lodCatalog}`);
    if (actor.hairIndex !== undefined) provenanceRefs.push(`built-bundle-hair-index:${actor.hairIndex}`);
    if (actor.hairGroom !== undefined) provenanceRefs.push(`built-bundle-hair-groom:${actor.hairGroom}`);
    return {
      actorId: actor.actorId,
      embodiment: "humanoid",
      role: (ACTOR_ROLES.has(actor.role) ? actor.role : "other") as EncounterRuntimeActorAsset["role"],
      model: bundleAsset({
        assetId: `built_person_${index}`,
        kind: "humanoid_model",
        displayName: `Built person ${index + 1}`,
        url: actor.glb,
        slotName: slotNameOf(actor.glb),
        provenanceRefs,
        sha256: actor.glbSha256,
      }),
      animationClips: [],
      gazeProfile: { defaultTarget: "learner_camera", supportsActorTargets: true },
    };
  });
  const environment = bundleAsset({
    assetId: "built_room",
    kind: "environment_model",
    displayName: "Built room",
    url: play.room.glb,
    slotName: slotNameOf(play.room.glb),
    provenanceRefs: [`built-bundle:${play.bundleIdentity}`],
  });
  const equipment = play.equipment.map((row, index) =>
    bundleAsset({
      assetId: `built_equipment_${index}`,
      kind: "equipment_model",
      displayName: row.equipmentId,
      url: row.glb,
      slotName: slotNameOf(row.glb),
      provenanceRefs: [`built-bundle:${play.bundleIdentity}`],
    }),
  );
  const stationContext: EncounterRuntimeSceneManifest["stationContext"] = input.stationContext ?? {
    title: input.scenarioId,
    subtitle: "",
    chiefConcern: "",
    initialVitals: "",
    interruption: "",
    stageAriaLabel: "Built case stage",
    canvasAriaLabel: "Built case canvas",
    initialDialogueText: "",
  };
  const sceneManifest: EncounterRuntimeSceneManifest = {
    schemaVersion: "openclinxr.runtime-scene-manifest.v1",
    manifestId: `built-bundle-${play.bundleIdentity.slice(0, 12)}`,
    source: "generated_scene_pipeline",
    scenarioId: input.scenarioId,
    stationId: input.stationId,
    environmentId: input.environmentId,
    stationContext,
    dialogueTurns: [],
    actorPlacements: {},
    equipmentPlacements: {},
    roomProps: [],
    productionReadinessClaimed: false,
    notEvidenceFor: [...NOT_EVIDENCE_FOR],
  };
  return {
    bundleId: `built-bundle:${play.bundleIdentity}`,
    stationId: input.stationId,
    scenarioId: input.scenarioId,
    assetStoreKind: "app_public_fixture",
    environment,
    actors,
    equipment: play.equipment.map((row, index) => ({ equipmentId: row.equipmentId, model: equipment[index]! })),
    uiSurfaces: [],
    sceneManifest,
    evidenceGateRefs: [],
    assemblyAuditMetadata: {
      schemaVersion: "openclinxr.runtime-bundle-assembly-audit.v1",
      claimBoundary: "asset_reference_audit_metadata_not_materialized_assets",
      sourceDefinitionRefs: [`built-bundle:${play.bundleIdentity}`],
      workOrderRefs: [],
      factoryRequestRefs: [],
      generatedAssetRefs: [],
      humanoidMetadataRefs: [],
      remediationPlanRefs: [],
      evidenceGateIds: [],
      fallbackPosture: {
        usesLocalFixtureFallbackAssets: false,
        fallbackAssetIds: [],
        learnerUseBlockedUntilEvidenceGatesAttach: true,
      },
      notEvidenceFor: [...NOT_EVIDENCE_FOR],
    },
    generatedAt: new Date().toISOString(),
    expiresAt: null,
    frozenForEncounter: true,
    notEvidenceFor: [...NOT_EVIDENCE_FOR],
    identityScope: "learner_runtime_opaque_bundle",
  };
}
