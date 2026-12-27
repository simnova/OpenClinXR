/**
 * Opt-in GNM expression bridge (default OFF).
 *
 * WHY: the compact GNM morph targets (`gnm-expression-runtime.ts`) can drive a
 * GNM mesh at runtime, but the shipped Anny/MPFB2 runtime must stay the 100%
 * default. Anny remains the phenotype source of truth. This bridge therefore
 * does nothing at all — no fetch, no scene node, no morph write, not even a
 * scene traverse — unless explicitly enabled (`enabled: true`,
 * `?gnmExpressionMode=1`, `OPENCLINXR_GNM_EXPRESSION_MODE=1` or the adapter's
 * native `OPENCLINXR_GNM_EXPRESSIONS=1`). The search/env are parsed ONCE, at
 * creation; the per-frame update never re-parses the URL.
 *
 * Per-frame drive (enabled only): for each slot the bridge reads exactly the
 * state the animation loop just wrote — `activeSpeech` presence, the runtime
 * expression cue only while speaking (that record goes stale after speech, so
 * idle slots use `slot.emotionExpression.weights` with the rest viseme), the
 * target emotion, and the face-rig blink intensity (written both speaking and
 * idle). Idle + neutral zeroes every GNM influence (blink excepted); idle +
 * another emotion resolves that emotion at rest. Weights are resolved with
 * `resolveGnmRuntimeExpressionWeights` and smoothed toward the target
 * with a 50 ms exponential time constant (frame-rate independent, snapping
 * below 1e-3 to 0, state held in a WeakMap keyed by mesh — or, in patient
 * mode, by slot root — never read back from the influences). Blink is
 * applied after smoothing: `eyes_close` takes
 * the max of smoothed and blink, `upper_lid_raise` scales by (1 - blink).
 * Every canonical GNM target present on a mesh is written every frame (no
 * latching, so speech end releases the mouth); a mesh carrying no GNM names
 * (canonical or alias) is never written.
 *
 * Mesh caching: morph meshes are collected per slot root ONCE into a WeakMap
 * cache and reused per frame without re-traversing the scene graph. A camera
 * entry is refreshed only when the root's direct `children` count changes or
 * when a head load settles (a generation counter bumped by the load
 * invalidates slot entries too); a patient-transfer entry is refreshed only
 * when the root's direct `children` count changes. Adding a mesh below an
 * existing child does not change the root's child count and is not picked
 * up — that is the stated refresh rule.
 *
 * Patient transfer (`?gnmAttach=patient`, only with the mode on): instead of
 * mounting a second head, the smoothed GNM weights for the patient slot
 * (the slot whose `actorId` matches `patientActorId`) are written onto the
 * patient's OWN Anny/MPFB2 morph targets via
 * `applyGnmExpressionWeightsToAnnyFace`, on every mesh under that slot's
 * root carrying those targets. One head: this mode never calls `loadHead`
 * and never adds, moves or removes any scene/camera node. The transfer runs
 * after the animation loop and overwrites the mapped targets the loop wrote
 * (mouth-open, blink closure, teeth viseme_aa, brow/eye/mouth FACS targets),
 * while other viseme_* targets keep the loop's values. Smoothing runs once
 * per patient root per update (never per mesh — a body carries many
 * primitives) and the same record is written to every cached mesh. With no
 * matching slot (or a null/undefined/"" `patientActorId`) it is a safe
 * no-op: no fallback slot, no camera mount, no morph write, and no
 * no-match warning. The same no-op applies when the patient root yields no
 * meshes (including a null/undefined runtime root): no target is resolved
 * and no smoothing state is created or advanced, so a later mesh starts
 * from zero with no pre-ramp. Each update publishes
 * `globalThis.__openClinXrGnmPatientTransfer` diagnostics (this property is
 * never created when disabled or in camera mode).
 *
 * Opt-in head (camera mode, the default): when enabled and a `loadHead`
 * loader is injected (the app passes its GLTFLoader so this package stays
 * testable without a network),
 * `/generated-humanoids/gnm_head_compact_16.glb` is loaded once and mounted
 * as a named `openclinxr.gnm-head` group parented to the preview camera at
 * 1:1 scale, facing the viewer, centred ~0.5 m in front of the camera (the
 * GLB is metres, +Y up, face toward +Z, spanning y 0.066..0.407,
 * x +-0.128, z -0.092..0.147; at fov 55 a 0.5 m distance frames the whole
 * head). It follows the currently speaking slot, otherwise the first slot;
 * with no slot it rests at 0. When the GLB declares
 * no material (detected from the parsed glTF JSON, `parser.json.materials`
 * absent — never guessed from a material's colour) every mesh gets a fresh
 * clean default MeshStandardMaterial (the GLB's vertex colours when present, otherwise a
 * skin tone; roughness 0.6, metalness 0) and
 * `frustumCulled = false`. No light is added to the scene; a single short-
 * range PointLight is attached to the head group itself so the matte head
 * reads against the room lighting. A failed load warns once, naming the
 * export command, and the slot drive continues without a head.
 *
 * Deterministic cue (`?gnmCue=neutral|speaking|pain|eyes_close`, only with
 * the mode on): holds the mounted head — or, in patient mode, the patient
 * transfer — at a fixed pose with no smoothing and no blink — neutral all
 * 0; speaking `jaw_drop = 1.0` (a geometry-review pose for the head: the
 * live speech path keeps its MOUTH_OPEN_CAP of 0.3, and the Anny transfer
 * caps jaw targets the same way); eyes_close = 1.0; pain the resolver's
 * pain weights at full. Unknown cue values are ignored with one warning.
 * A cue without the mode does nothing.
 *
 * Diagnostics (enabled only): in camera mode, after the head load settles,
 * if zero morph targets matched across the head and all slots, one
 * `[gnm-expression]` warning fires (patient mode never warns this).
 * The scene carries a refreshed `openClinXrGnmExpression`
 * userData record `{ headLoaded, cue, appliedMeshes, appliedTargets, attachTarget }` each
 * frame while enabled (`attachTarget` is `"camera"` in camera mode,
 * `"patient-anny-transfer"` or `"patient-missing"` in patient mode).
 *
 * claimScope: opt-in morph-weight resolution/application only.
 * notEvidenceFor: clinical affect, validated expression quality, Quest.
 * Anny remains the phenotype source of truth.
 */

import { Group, type Mesh, MeshStandardMaterial, type Object3D, PointLight } from "three";
import {
  expressionWeightsForEmotion,
  type UiXrExpressionEmotion,
  type UiXrExpressionWeights,
} from "./actor-turn-plan-consumption.js";
import {
  applyGnmExpressionWeightsToAnnyFace,
  hasAnnyMpfbFaceMorphs,
} from "./gnm-anny-expression-transfer.js";
import {
  applyGnmExpressionWeightsToMorphDict,
  GNM_CHANNEL_ALIASES,
  GNM_EXPRESSION_CHANNELS,
  type GnmExpressionChannel,
  isGnmExpressionModeEnabled,
  resolveGnmRuntimeExpressionWeights,
} from "./gnm-expression-runtime.js";

const HEAD_URL = "/generated-humanoids/gnm_head_compact_16.glb" as const;
const HEAD_EXPORT_COMMAND =
  "tools/openclinxr/asset-pipeline/gnm-head/export_compact_16_glb.py --output apps/ui-xr/public/generated-humanoids/gnm_head_compact_16.glb" as const;
const SMOOTHING_TAU_SECONDS = 0.05;
const SNAP_BELOW = 1e-3;
const KNOWN_EMOTIONS = new Set<string>(["neutral", "anxious", "concerned", "reassured", "pain"]);
const KNOWN_CUES = new Set<string>(["neutral", "speaking", "pain", "eyes_close"]);
const GNM_NAME_SET = new Set<string>([
  ...GNM_EXPRESSION_CHANNELS,
  ...Object.values(GNM_CHANNEL_ALIASES).flatMap((aliases) => [...aliases]),
]);

export type GnmCue = "neutral" | "speaking" | "pain" | "eyes_close";

/** Structural result a head loader resolves with (the real GLTF satisfies it). */
export type GnmHeadLoad = {
  scene: Object3D;
  parser?: { json?: { materials?: unknown } | undefined } | undefined;
};

export type GnmExpressionBridgeOptions = {
  enabled?: boolean | undefined;
  search?: string | undefined;
  env?: Record<string, string | undefined> | undefined;
  /** Injected head loader (the app passes GLTFLoader); called at most once, only when enabled. */
  loadHead?: ((url: string) => Promise<GnmHeadLoad>) | undefined;
};

/** The slice of a generated-humanoid slot this bridge reads (a real slot satisfies it). */
export type GnmExpressionBridgeSlot = {
  actorId?: string | undefined;
  root: Object3D;
  activeSpeech?: unknown;
  emotionExpression: {
    targetEmotion: string;
    weights: UiXrExpressionWeights;
  };
};

export type GnmExpressionBridgeUpdate = {
  slots: readonly GnmExpressionBridgeSlot[];
  patientActorId?: string | null | undefined;
  scene?: Object3D | null | undefined;
  camera?: Object3D | null | undefined;
  nowMs: number;
  deltaSeconds: number;
};

export type GnmExpressionBridgeUpdateResult = {
  enabled: boolean;
  appliedMeshes: number;
  appliedTargets: number;
  headLoaded: boolean;
  cue: GnmCue | null;
};

export type GnmExpressionBridge = {
  update: (input: GnmExpressionBridgeUpdate) => GnmExpressionBridgeUpdateResult;
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function zeroWeights(): Record<string, number> {
  return Object.fromEntries(GNM_EXPRESSION_CHANNELS.map((channel) => [channel, 0]));
}

function queryParam(search: string | undefined, name: string): string | null {
  if (!search) {
    return null;
  }
  const query = search.includes("?") ? search.slice(search.indexOf("?") + 1) : search;
  return new URLSearchParams(query).get(name);
}

function normalizeEmotion(emotion: string | undefined): UiXrExpressionEmotion {
  return typeof emotion === "string" && KNOWN_EMOTIONS.has(emotion) ? (emotion as UiXrExpressionEmotion) : "neutral";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

function numberField(record: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = record?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function morphMeshOf(object: Object3D): Mesh | undefined {
  const mesh = object as Mesh;
  const dict = mesh.morphTargetDictionary;
  const influences = mesh.morphTargetInfluences;
  if (typeof dict !== "object" || dict === null || Array.isArray(dict) || !Array.isArray(influences)) {
    return undefined;
  }
  return Object.keys(dict).some((name) => GNM_NAME_SET.has(name)) ? mesh : undefined;
}

function matchedTargetCount(mesh: Mesh): number {
  const dict = mesh.morphTargetDictionary;
  const influences = mesh.morphTargetInfluences;
  if (!dict || !influences) {
    return 0;
  }
  let matched = 0;
  for (const channel of GNM_EXPRESSION_CHANNELS) {
    const names = Object.hasOwn(dict, channel) ? [channel] : GNM_CHANNEL_ALIASES[channel];
    const reached = names.some((name) => {
      const index = dict[name];
      return typeof index === "number" && Number.isInteger(index) && index >= 0 && index < influences.length;
    });
    if (reached) {
      matched += 1;
    }
  }
  return matched;
}

function collectGnmMeshes(root: Object3D): { meshes: Mesh[]; matchedTargets: number } {
  const meshes: Mesh[] = [];
  let matchedTargets = 0;
  root.traverse((object) => {
    const mesh = morphMeshOf(object);
    if (mesh) {
      meshes.push(mesh);
      matchedTargets += matchedTargetCount(mesh);
    }
  });
  return { meshes, matchedTargets };
}

type SlotCacheEntry = { childCount: number; generation: number; meshes: Mesh[]; matchedTargets: number };
type SlotTarget = { weights: Record<string, number>; blink: number };

type GnmPatientTransferDebug = {
  active: boolean;
  mode: "anny-transfer";
  patientActorId: string | null;
  meshCount: number;
  appliedCount: number;
  nonZeroCount: number;
  maxWeight: number;
  lastGnmWeights: Record<string, number>;
};

function blinkOf(slot: GnmExpressionBridgeSlot): number {
  const cue = asRecord(slot.root.userData?.["openClinXrFaceRigRuntimeCue"]);
  return clamp01(numberField(cue, "blinkIntensity") ?? 0);
}

function targetForSlot(slot: GnmExpressionBridgeSlot): SlotTarget {
  const emotion = normalizeEmotion(slot.emotionExpression?.targetEmotion);
  const blink = blinkOf(slot);
  if (slot.activeSpeech !== undefined && slot.activeSpeech !== null) {
    // Only while speaking: the runtime expression cue goes stale after speech.
    const cue = asRecord(slot.root.userData?.["openClinXrRuntimeExpressionCue"]);
    const cueWeightRecord = asRecord(cue?.["expressionWeights"]);
    const baseWeights: UiXrExpressionWeights = {
      mouthOpen: clamp01(numberField(cueWeightRecord, "mouthOpen") ?? slot.emotionExpression.weights?.mouthOpen ?? 0),
      browConcern: clamp01(numberField(cueWeightRecord, "browConcern") ?? slot.emotionExpression.weights?.browConcern ?? 0),
      cheekTension: clamp01(numberField(cueWeightRecord, "cheekTension") ?? slot.emotionExpression.weights?.cheekTension ?? 0),
    };
    const viseme = typeof cue?.["currentViseme"] === "string" ? (cue["currentViseme"] as string) : "rest";
    // Full viseme weight: each viseme's mouth targets already encode how open it
    // is, so weighting by mouthOpenness would apply openness twice and a closed
    // viseme (openness 0.08) would never seal the lips.
    return { weights: resolveGnmRuntimeExpressionWeights(emotion, baseWeights, { shape: viseme, weight: 1 }), blink };
  }
  if (emotion === "neutral") {
    return { weights: zeroWeights(), blink };
  }
  return {
    weights: resolveGnmRuntimeExpressionWeights(emotion, slot.emotionExpression.weights, { shape: "rest" }),
    blink,
  };
}

function cueWeights(cue: GnmCue): Record<string, number> {
  if (cue === "speaking") {
    // Geometry-review pose for the inspection head. The live speech path keeps
    // the resolver's MOUTH_OPEN_CAP of 0.3; only this cue writes jaw_drop = 1.
    return { ...zeroWeights(), jaw_drop: 1 };
  }
  if (cue === "eyes_close") {
    return { ...zeroWeights(), eyes_close: 1 };
  }
  if (cue === "pain") {
    return resolveGnmRuntimeExpressionWeights("pain", expressionWeightsForEmotion("pain"));
  }
  return zeroWeights();
}

/**
 * Create the opt-in GNM expression bridge. Parsing (mode + cue) happens once
 * here. `update` is the per-frame drive: call it right after the animation
 * loop has written each slot's cues. When disabled it returns at once —
 * no fetch, no scene node, no morph write.
 */
export function createGnmExpressionBridge(options?: GnmExpressionBridgeOptions): GnmExpressionBridge {
  const env: Record<string, string | undefined> = { ...options?.env };
  if (env["OPENCLINXR_GNM_EXPRESSION_MODE"] === "1") {
    env["OPENCLINXR_GNM_EXPRESSIONS"] = "1";
  }
  const enabled =
    options?.enabled === true ||
    queryParam(options?.search, "gnmExpressionMode") === "1" ||
    isGnmExpressionModeEnabled({ env });

  let cue: GnmCue | null = null;
  let attachMode: "camera" | "patient" = "camera";
  if (enabled) {
    const rawCue = queryParam(options?.search, "gnmCue");
    if (rawCue !== null && rawCue !== "") {
      if (KNOWN_CUES.has(rawCue)) {
        cue = rawCue as GnmCue;
      } else {
        console.warn(
          `[gnm-expression] unknown gnmCue "${rawCue}" ignored; expected one of neutral|speaking|pain|eyes_close`,
        );
      }
    }
    const rawAttach = queryParam(options?.search, "gnmAttach");
    if (rawAttach !== null && rawAttach !== "") {
      const normalizedAttach = rawAttach.toLowerCase();
      if (normalizedAttach === "patient") {
        attachMode = "patient";
      } else if (normalizedAttach === "camera") {
        attachMode = "camera";
      } else {
        console.warn(
          `[gnm-expression] unknown gnmAttach "${rawAttach}" ignored; expected one of patient|camera`,
        );
      }
    }
  }

  const smoothedByObject = new WeakMap<Object3D, Partial<Record<GnmExpressionChannel, number>>>();
  const slotCache = new WeakMap<Object3D, SlotCacheEntry>();
  let generation = 0;
  let lastCamera: Object3D | null | undefined;
  let lastScene: Object3D | null | undefined;
  let headGroup: Group | undefined;
  let headMeshes: Mesh[] = [];
  let headMatchedTargets = 0;
  let headLoaded = false;
  let headLoadStarted = false;
  let headLoadFailed = false;
  let warnedNoMatch = false;
  let warnedLoadFailure = false;

  const slotMeshes = (root: Object3D | null | undefined): SlotCacheEntry => {
    const empty: SlotCacheEntry = { childCount: -1, generation, meshes: [], matchedTargets: 0 };
    if (!root || typeof root.traverse !== "function" || !Array.isArray(root.children)) {
      return empty;
    }
    const cached = slotCache.get(root);
    if (cached && cached.childCount === root.children.length && cached.generation === generation) {
      return cached;
    }
    // Refresh rule: rebuild only when the root's direct child count changed
    // or a head load settled (generation bump). See the module doc.
    const collected = collectGnmMeshes(root);
    const entry: SlotCacheEntry = {
      childCount: root.children.length,
      generation,
      meshes: collected.meshes,
      matchedTargets: collected.matchedTargets,
    };
    slotCache.set(root, entry);
    return entry;
  };

  const finalWeightsFor = (key: Object3D, target: SlotTarget, deltaSeconds: number, deterministic: boolean): Record<string, number> => {
    if (deterministic) {
      return { ...target.weights };
    }
    let state = smoothedByObject.get(key);
    if (!state) {
      state = {};
      smoothedByObject.set(key, state);
    }
    const delta = Number.isFinite(deltaSeconds) && deltaSeconds > 0 ? deltaSeconds : 0;
    const alpha = 1 - Math.exp(-delta / SMOOTHING_TAU_SECONDS);
    const smoothed: Record<string, number> = {};
    for (const channel of GNM_EXPRESSION_CHANNELS) {
      const goal = clamp01(Number(target.weights[channel] ?? 0));
      const previous = state[channel] ?? 0;
      const next = previous + (goal - previous) * alpha;
      const snapped = Math.abs(next) < SNAP_BELOW ? 0 : next;
      state[channel] = snapped;
      smoothed[channel] = snapped;
    }
    smoothed["eyes_close"] = Math.max(smoothed["eyes_close"] ?? 0, target.blink);
    smoothed["upper_lid_raise"] = (smoothed["upper_lid_raise"] ?? 0) * (1 - target.blink);
    return smoothed;
  };

  const writeMesh = (mesh: Mesh, weights: Record<string, number>, deterministic: boolean): number => {
    const dict = mesh.morphTargetDictionary;
    const influences = mesh.morphTargetInfluences;
    if (!dict || !influences) {
      return 0;
    }
    const result = applyGnmExpressionWeightsToMorphDict(dict, influences, weights, {
      gnmExpressionMode: true,
      blend: 1,
      jawDropCap: deterministic ? Number.POSITIVE_INFINITY : undefined,
    });
    return result.appliedCount;
  };

  const patientCache = new WeakMap<Object3D, { childCount: number; meshes: Mesh[] }>();

  const patientMeshes = (root: Object3D | null | undefined): Mesh[] => {
    if (!root || typeof root.traverse !== "function" || !Array.isArray(root.children)) {
      return [];
    }
    const cached = patientCache.get(root);
    if (cached && cached.childCount === root.children.length) {
      return cached.meshes;
    }
    // Refresh rule: rebuild only when the root's direct child count changed.
    const meshes: Mesh[] = [];
    root.traverse((object) => {
      const mesh = object as Mesh;
      const dict = mesh.morphTargetDictionary;
      const influences = mesh.morphTargetInfluences;
      if (typeof dict !== "object" || dict === null || Array.isArray(dict) || !Array.isArray(influences)) {
        return;
      }
      if (hasAnnyMpfbFaceMorphs(dict)) {
        meshes.push(mesh);
      }
    });
    patientCache.set(root, { childCount: root.children.length, meshes });
    return meshes;
  };

  const clearAttachUserData = (): void => {
    if (!headGroup) {
      return;
    }
    headGroup.userData["gnmAttachMode"] = "camera";
  };

  const placeHead = (): void => {
    if (!headGroup) {
      return;
    }
    const parent = lastCamera ?? lastScene;
    if (parent && headGroup.parent !== parent) {
      parent.add(headGroup);
    }
    clearAttachUserData();
  };

  const startHeadLoad = (): void => {
    if (!options?.loadHead) {
      return;
    }
    headLoadStarted = true;
    options.loadHead(HEAD_URL).then(
      (gltf) => {
        const group = new Group();
        group.name = "openclinxr.gnm-head";
        group.position.set(0, 0, -0.5);
        const inner = gltf.scene;
        // GLB is metres, +Y up, face toward +Z, y 0.066..0.407, z -0.092..0.147:
        // offset by the negative bounds centre so the head is centred 0.5 m out.
        inner.position.set(0, -0.2365, -0.0275);
        inner.scale.set(1, 1, 1);
        group.add(inner);
        const declaresMaterials = gltf.parser?.json?.materials !== undefined;
        group.traverse((object) => {
          const mesh = object as Mesh;
          mesh.frustumCulled = false;
          if (!declaresMaterials && typeof mesh.isMesh === "boolean") {
            const colored = mesh.geometry.hasAttribute("color");
            mesh.material = new MeshStandardMaterial({ color: colored ? 0xffffff : 0xb07a5c, vertexColors: colored, roughness: 0.6, metalness: 0 });
          }
        });
        const keyLight = new PointLight(0xffffff, 0.5, 2, 2);
        keyLight.name = "openclinxr.gnm-head-key-light";
        keyLight.position.set(0.25, 0.35, 0.35);
        group.add(keyLight);
        headGroup = group;
        const collected = collectGnmMeshes(group);
        headMeshes = collected.meshes;
        headMatchedTargets = collected.matchedTargets;
        headLoaded = true;
        generation += 1;
        placeHead();
      },
      (error: unknown) => {
        headLoadFailed = true;
        generation += 1;
        if (!warnedLoadFailure) {
          warnedLoadFailure = true;
          const detail = error instanceof Error ? error.message : String(error);
          console.warn(
            `[gnm-expression] failed to load GNM head from ${HEAD_URL} (${detail}); export it with: ${HEAD_EXPORT_COMMAND}`,
          );
        }
      },
    );
  };

  const update = (input: GnmExpressionBridgeUpdate): GnmExpressionBridgeUpdateResult => {
    if (!enabled) {
      return { enabled: false, appliedMeshes: 0, appliedTargets: 0, headLoaded: false, cue: null };
    }
    if (attachMode === "patient") {
      const slots = input.slots ?? [];
      const requestedPatientActorId =
        typeof input.patientActorId === "string" && input.patientActorId !== "" ? input.patientActorId : null;
      const patientSlot =
        requestedPatientActorId === null
          ? undefined
          : slots.find((candidate) => candidate.actorId === requestedPatientActorId);
      let appliedMeshes = 0;
      let appliedTargets = 0;
      let meshCount = 0;
      let appliedCount = 0;
      let nonZeroCount = 0;
      let maxWeight = 0;
      let lastGnmWeights: Record<string, number> = {};
      if (patientSlot) {
        const meshes = patientMeshes(patientSlot.root);
        meshCount = meshes.length;
        if (meshes.length > 0) {
          const target: SlotTarget = cue ? { weights: cueWeights(cue), blink: 0 } : targetForSlot(patientSlot);
          const finalWeights = finalWeightsFor(patientSlot.root, target, input.deltaSeconds, cue !== null);
          lastGnmWeights = { ...finalWeights };
          for (const mesh of meshes) {
            const dict = mesh.morphTargetDictionary;
            const influences = mesh.morphTargetInfluences;
            if (!dict || !influences) {
              continue;
            }
            const result = applyGnmExpressionWeightsToAnnyFace(dict, influences, finalWeights, { enabled: true });
            appliedCount += result.appliedCount;
            nonZeroCount += result.nonZeroCount;
            maxWeight = Math.max(maxWeight, result.maxWeight);
            if (result.appliedCount > 0) {
              appliedMeshes += 1;
              appliedTargets += result.appliedCount;
            }
          }
        }
      }
      const debug: GnmPatientTransferDebug = {
        active: meshCount > 0,
        mode: "anny-transfer",
        patientActorId: requestedPatientActorId,
        meshCount,
        appliedCount,
        nonZeroCount,
        maxWeight,
        lastGnmWeights: { ...lastGnmWeights },
      };
      (globalThis as { __openClinXrGnmPatientTransfer?: GnmPatientTransferDebug })[
        "__openClinXrGnmPatientTransfer"
      ] = debug;
      if (input.scene) {
        input.scene.userData["openClinXrGnmExpression"] = {
          headLoaded: false,
          cue,
          appliedMeshes,
          appliedTargets,
          attachTarget: patientSlot ? "patient-anny-transfer" : "patient-missing",
        };
      }
      return { enabled: true, appliedMeshes, appliedTargets, headLoaded: false, cue };
    }
    if (input.camera) {
      lastCamera = input.camera;
    }
    if (input.scene) {
      lastScene = input.scene;
    }
    if (!headLoadStarted && options?.loadHead) {
      startHeadLoad();
    }
    placeHead();

    let appliedMeshes = 0;
    let appliedTargets = 0;
    let matchedTargets = 0;
    const slots = input.slots ?? [];
    for (const slot of slots) {
      const entry = slotMeshes(slot.root);
      matchedTargets += entry.matchedTargets;
      if (entry.meshes.length === 0) {
        continue;
      }
      const target = targetForSlot(slot);
      for (const mesh of entry.meshes) {
        const applied = writeMesh(mesh, finalWeightsFor(mesh, target, input.deltaSeconds, false), false);
        if (applied > 0) {
          appliedMeshes += 1;
          appliedTargets += applied;
        }
      }
    }

    if (headLoaded && headGroup) {
      matchedTargets += headMatchedTargets;
      const sourceSlot =
        slots.find((slot) => slot.activeSpeech !== undefined && slot.activeSpeech !== null) ?? slots[0];
      const target: SlotTarget = cue
        ? { weights: cueWeights(cue), blink: 0 }
        : sourceSlot
          ? targetForSlot(sourceSlot)
          : { weights: zeroWeights(), blink: 0 };
      for (const mesh of headMeshes) {
        const applied = writeMesh(mesh, finalWeightsFor(mesh, target, input.deltaSeconds, cue !== null), cue !== null);
        if (applied > 0) {
          appliedMeshes += 1;
          appliedTargets += applied;
        }
      }
    }

    if (matchedTargets === 0 && !warnedNoMatch && !headLoadFailed) {
      const settled = headLoaded || !options?.loadHead;
      if (settled) {
        warnedNoMatch = true;
        console.warn(
          "[gnm-expression] no GNM morph targets matched on the GNM head or any actor slot; " +
            `the opt-in head is served from ${HEAD_URL} (export: ${HEAD_EXPORT_COMMAND}) and actor meshes carry GNM names only on GNM assets`,
        );
      }
    }

    if (input.scene) {
      input.scene.userData["openClinXrGnmExpression"] = {
        headLoaded,
        cue,
        appliedMeshes,
        appliedTargets,
        attachTarget: "camera",
      };
    }
    return { enabled: true, appliedMeshes, appliedTargets, headLoaded, cue };
  };

  return { update };
}
