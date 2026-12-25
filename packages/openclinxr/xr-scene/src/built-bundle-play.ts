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
import type { Object3D } from "three";
import { loadBundleStrandHair, type LoadBundleStrandHairOptions } from "./strand-hair/load-bundle-strand-hair.js";

export type BuiltBundleActorManifest = {
  actorId: string;
  role?: string | undefined;
  glb: string;
  lodCatalog?: string | undefined;
  hairIndex?: string | undefined;
  hairGroom?: string | undefined;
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
  | { kind: "refused"; reason: string; message: string; preview?: boolean | undefined }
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
        glbSha256?: string | undefined;
      }>;
      room: { glb: string; rig?: string | undefined };
      equipment: Array<{ equipmentId: string; glb: string }>;
    };

const REFUSAL_FALLBACK =
  "This case has no built patient and room yet. Build the patient and room, then it can be played.";

/** The only words a learner ever sees for a refused built case (P1 point 3). */
export const LEARNER_REFUSAL_MESSAGE = "This case is not ready yet. Ask your faculty.";
const PRECISE_DAMAGED_MESSAGE = "A built file for this case is damaged or missing. Build the patient and room again.";
/** Measured deck top of the bank stretcher GLB (stretcher-sketchfab-ccby provenance: deck 0.725 m). */
const BUILT_STRETCHER_DECK_TOP_M = 0.725;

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
      // Only a server `refused_preview` answer honours the faculty flag;
      // a learner 409 body folded above stays a learner refusal.
      preview: body["play"] === "refused_preview",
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

/**
 * The refused screen (P1 point 3). Learners see the case title and the one
 * generic message — stage, clock, trace panel, patient note and Enter VR
 * are hidden and trace buttons cleared, so the start never happened.
 * Faculty preview keeps the room and shows the precise message.
 */
export function paintRefusedScreen(
  documentRef: Document,
  input: { title: string; message: string; learner: boolean },
): void {
  const titleEl = documentRef.querySelector<HTMLElement>("header h1");
  if (titleEl && input.title.length > 0) titleEl.textContent = input.title;
  const shown = input.learner ? LEARNER_REFUSAL_MESSAGE : input.message;
  const messageEl = documentRef.querySelector<HTMLElement>("#explicit-case-message");
  if (messageEl) messageEl.textContent = shown;
  const dialogueEl = documentRef.querySelector<HTMLElement>("#dialogue-line");
  if (dialogueEl) dialogueEl.textContent = shown;
  if (!input.learner) return;
  // P2: one centred plain page — the shell takes the refused-learner class
  // (single centred column in styles.css) instead of leaving the hidden
  // stage's empty grid column beside a shifted panel.
  documentRef.querySelector<HTMLElement>(".station-shell")?.classList.add("refused-learner");
  // `hidden` alone loses to the page's display rules (.stage/.timer-row
  // etc. set display in CSS), so hide explicitly as well.
  const hide = (el: HTMLElement | null | undefined): void => {
    if (!el) return;
    el.hidden = true;
    el.style.display = "none";
  };
  for (const sel of [".stage", "#station-canvas", ".timer-row", ".ehr-panel", ".dialogue-panel", ".trace-panel", ".exam-flow-panel", ".evidence-panel", ".runtime-posture-panel", "#room-placeholder-note", "header .subtle", "#doorway-eyebrow", "#doorway-station", "footer"]) {
    for (const el of documentRef.querySelectorAll<HTMLElement>(sel)) hide(el);
  }
  const traceActions = documentRef.querySelector<HTMLElement>("#trace-actions");
  if (traceActions) traceActions.innerHTML = "";
  const note = documentRef.querySelector<HTMLTextAreaElement>("#patient-note-text");
  if (note) {
    hide(note);
    note.disabled = true;
  }
  const enterXr = documentRef.querySelector<HTMLButtonElement>("#enter-xr-button");
  if (enterXr) {
    hide(enterXr);
    enterXr.disabled = true;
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

export type BuiltBundleInitializeDeps = {
  apiBaseUrl: string;
  scenarioId: string;
  facultyPreview: boolean;
  authored: () => boolean;
  title: () => string | undefined;
  scenario: () => { environment?: { environmentId?: string | undefined; name?: string | undefined } | undefined } | undefined;
  view: () => {
    title: string;
    chiefConcern: string;
    initialVitals?: string | undefined;
    interruption: string;
    stageAriaLabel: string;
    canvasAriaLabel: string;
  };
  initialDialogueText: () => string;
  stationId: () => string;
  useBundle: (bundle: LearnerRuntimeAssetBundle) => void;
  recordPhase: (phase: string) => void;
  fetchFn?: typeof fetch | undefined;
};

export type BuiltBundleAssetFailure = {
  kind: "hair" | "equipment";
  actorId?: string | undefined;
  equipmentId?: string | undefined;
  detail?: string | undefined;
};

let playState: BuiltBundlePlay | undefined;
let playTitle: string | undefined;
let playFacultyPreview = false;
let playRecordPhase: ((phase: string) => void) | undefined;

function paintCurrentRefusal(documentRef: Document): void {
  if (playState?.kind !== "refused") return;
  const titleEl = documentRef.querySelector<HTMLElement>("header h1");
  paintRefusedScreen(documentRef, {
    title: playTitle ?? titleEl?.textContent ?? "",
    message: playState.message,
    learner: !playFacultyPreview,
  });
}

function publishEvidence(): void {
  if (typeof window === "undefined" || playState === undefined) return;
  const evidence =
    playState.kind === "built"
      ? { kind: "built", bundleIdentity: playState.bundleIdentity }
      : playState.kind === "refused"
        ? { kind: "refused", reason: playState.reason, message: playState.message }
        : { kind: "shipped" };
  (window as unknown as Record<string, unknown>)["__openClinXrBuiltBundlePlay"] = evidence;
}

/**
 * The one xr-scene entry for built-bundle play (P1 point 7). All F4 wiring
 * decisions — initialize/refuse/cast/rig/equipment/deck/stretcher/hair
 * failure — read this module's state through here; the app keeps only the
 * one-line adapters that hand it local getters.
 */
export const builtBundlePlay = {
  isFacultyPreview(search: string): boolean {
    return new URLSearchParams(search).get("preview") === "faculty";
  },
  isPlaying(): boolean {
    return playState?.kind === "built";
  },
  isRefusedForLearner(): boolean {
    return playState?.kind === "refused" && !playFacultyPreview;
  },
  async initialize(deps: BuiltBundleInitializeDeps): Promise<"built" | "refused-learner" | "refused-preview" | "shipped" | "not-authored"> {
    playState = undefined;
    playFacultyPreview = false;
    playTitle = undefined;
    playRecordPhase = deps.recordPhase;
    if (!deps.authored() || !deps.apiBaseUrl) return "not-authored";
    playTitle = deps.title();
    const play = await fetchBuiltBundlePlay({
      apiBaseUrl: deps.apiBaseUrl,
      scenarioId: deps.scenarioId,
      facultyPreview: deps.facultyPreview,
      ...(deps.fetchFn !== undefined ? { fetchFn: deps.fetchFn } : {}),
    });
    playState = play;
    publishEvidence();
    if (play.kind === "built") {
      playFacultyPreview = deps.facultyPreview;
      const scenario = deps.scenario();
      const view = deps.view();
      deps.useBundle(
        synthesizeLearnerBundleFromBuiltBundle(play, {
          scenarioId: deps.scenarioId,
          version: play.version,
          environmentId: scenario?.environment?.environmentId ?? "ob_triage_room_v1",
          stationId: deps.stationId(),
          stationContext: {
            title: deps.title() ?? view.title,
            subtitle: scenario?.environment?.name ?? "",
            chiefConcern: view.chiefConcern,
            initialVitals: view.initialVitals ?? "",
            interruption: view.interruption,
            stageAriaLabel: view.stageAriaLabel,
            canvasAriaLabel: view.canvasAriaLabel,
            initialDialogueText: deps.initialDialogueText(),
          },
        }),
      );
      deps.recordPhase("built_bundle_loaded");
      return "built";
    }
    if (play.kind === "refused") {
      playFacultyPreview = deps.facultyPreview && play.preview === true;
      deps.recordPhase(playFacultyPreview ? "built_bundle_refused_preview" : "built_bundle_refused");
      return playFacultyPreview ? "refused-preview" : "refused-learner";
    }
    return "shipped";
  },
  paintRefusal(documentRef: Document): void {
    paintCurrentRefusal(documentRef);
  },
  failAfterStart(documentRef: Document, info: BuiltBundleAssetFailure): void {
    playState = { kind: "refused", reason: "damaged_bundle", message: PRECISE_DAMAGED_MESSAGE };
    publishEvidence();
    playRecordPhase?.("built_bundle_failed_after_start");
    console.warn(`built-bundle failed after start kind=${info.kind} detail=${info.detail ?? ""}`);
    paintCurrentRefusal(documentRef);
  },
  castPath(input: { actorId: string }, fallback: () => string): string {
    if (playState?.kind === "built") {
      const url = builtBundleGlbUrlForActor(playState, input.actorId);
      if (url !== undefined) return url;
    }
    return fallback();
  },
  rigOverride(): { rigUrl: string } | Record<string, never> {
    return playState?.kind === "built" && playState.room.rig !== undefined ? { rigUrl: playState.room.rig } : {};
  },
  equipmentPath(
    bundleModel: { blob: { url: string } } | undefined,
    item: { gltfFileName?: string | undefined },
  ): string {
    return bundleModel?.blob.url.includes("/built-bundle/") === true
      ? bundleModel.blob.url
      : `/xr-assets/medical-equipment/${item.gltfFileName}`;
  },
  assetUrl(asset: { blob: { url: string } }): string | undefined {
    return asset.blob.url.includes("/built-bundle/") ? asset.blob.url : undefined;
  },
  // P2: the measured built-stretcher deck applies only when the support
  // actually found for this plant is the built stretcher slot. A built
  // chair or exam-surface case keeps the caller's own support height.
  deckTopY(fallback: number, support?: Object3D | null): number {
    return playState?.kind === "built" && support?.userData?.["openClinXrBuiltStretcherSupport"] === true
      ? BUILT_STRETCHER_DECK_TOP_M
      : fallback;
  },
  findStretcher(slot: Object3D, fallback: () => Object3D | null): Object3D | null {
    if (playState?.kind === "built") {
      let root: Object3D = slot;
      while (root.parent) root = root.parent;
      let found: Object3D | null = null;
      root.traverse((node) => {
        if (!found && node.userData?.["openClinXrBuiltStretcherSupport"] === true) found = node;
      });
      if (found !== null) return found;
    }
    return fallback();
  },
  loadHair(actor: Object3D, options: LoadBundleStrandHairOptions): Promise<boolean> {
    return loadBundleStrandHair(actor, options);
  },
};
