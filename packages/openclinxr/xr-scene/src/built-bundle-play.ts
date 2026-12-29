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
import type { LearnerRuntimeAssetBundle } from "@openclinxr/asset-registry/runtime-bundles";
import type { Object3D, PerspectiveCamera } from "three";
import { loadBundleStrandHair, type LoadBundleStrandHairOptions } from "@xr-scene-lib/hair-loading";
import {
  LEARNER_REFUSAL_MESSAGE,
  REFUSAL_FALLBACK,
  resolveBuiltBundlePlay,
  type BuiltBundleActorManifest,
  type BuiltBundleManifestBody,
  type BuiltBundlePlay,
  type BuiltLayout,
} from "@xr-scene-lib/built-bundle";
import { builtBundleGlbUrlForActor, synthesizeLearnerBundleFromBuiltBundle } from "@xr-scene-lib/built-bundle";

export {
  builtBundleGlbUrlForActor,
  synthesizeLearnerBundleFromBuiltBundle,
  LEARNER_REFUSAL_MESSAGE,
  resolveBuiltBundlePlay,
  type BuiltBundleActorManifest,
  type BuiltBundleManifestBody,
  type BuiltBundlePlay,
  type BuiltLayout,
};

const PRECISE_DAMAGED_MESSAGE = "A built file for this case is damaged or missing. Build the patient and room again.";
/** Measured deck top of the bank stretcher GLB (stretcher-sketchfab-ccby provenance: deck 0.725 m). */
const BUILT_STRETCHER_DECK_TOP_M = 0.725;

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
  /**
   * LAY2: stand the learner at the planned start looking at the patient's
   * face. Returns true when a planned start was applied (the caller then
   * stands the wide-preview latch down). Camera position is world; it is
   * converted into rig-local space exactly as the interior latch does.
   */
  applyPlannedLearnerStart(camera: PerspectiveCamera, rig: Object3D): boolean {
    const start = playState?.kind === "built" ? playState.layout?.learnerStart : undefined;
    if (start === undefined) return false;
    camera.position.set(start.position.x, start.position.y, start.position.z);
    rig.updateMatrixWorld(true);
    rig.worldToLocal(camera.position);
    camera.lookAt(start.lookAt.x, start.lookAt.y, start.lookAt.z);
    camera.userData["openClinXrCameraFraming"] = "planned_learner_start_from_room_layout";
    return true;
  },
  /** The shipped wide default framing (position/look/framing stamp), for when no planned start applies. */
  applyDefaultWideFraming(camera: PerspectiveCamera): void {
    camera.position.set(0, 1.48, 5.35);
    camera.lookAt(0, 1.04, -0.18);
    camera.userData["openClinXrCameraFraming"] = "wide_clean_dynamic_encounter_room_review_three_actor_context";
  },
  /** LAY2: place the wall clock on its planned fixture centre (and show it: a planned fixture, not a primitive fallback). */
  applyPlannedWallClock(mesh: Object3D, hiddenForComparatorCapture: boolean): void {
    const fixture = playState?.kind === "built"
      ? playState.layout?.wallFixtures.find((row) => /clock/u.test(row.name))
      : undefined;
    if (fixture === undefined) return;
    mesh.position.set(fixture.centre.x, fixture.centre.y, fixture.centre.z);
    if (!hiddenForComparatorCapture) mesh.visible = true;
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
    if (playState?.kind !== "built") return fallback;
    // LAY2: a planned support stamps its measured deck top on the slot;
    // that wins over the built-stretcher constant (bed deck ≠ stretcher deck).
    const stamped = support?.userData?.["deckTopYMeters"];
    if (typeof stamped === "number" && Number.isFinite(stamped)) return stamped;
    return support?.userData?.["openClinXrBuiltStretcherSupport"] === true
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
