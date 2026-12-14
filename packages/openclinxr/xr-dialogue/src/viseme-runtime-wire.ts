/**
 * Runtime wire: driveVisemeTimeline → applyVisemeWeights → live mesh morphs (#63).
 *
 * WHY: #45 and #62 landed correct and inert. main.ts wrote morphTargetInfluences[0] and
 * openclinxr_* expression targets only — never named viseme_* weights. This module is the
 * vertical connection; main.ts call sites stay thin (size-frozen).
 *
 * Decisions (not locked by brief):
 * - Interpolation: step (same as #45); frame pick by speech progress.
 * - Dialogue phonemes (a/e/m/sil) mapped to ARKit-style tokens that resolve on shipped GLBs
 *   (viseme_AA, viseme_E, …). Never invent target names outside the mesh dictionary.
 * - claimScope: mouth morph application only. notEvidenceFor anatomy / bind-pose.
 */

import {
  driveVisemeTimeline,
  frameDurationSeconds,
  JAW_OPEN_TEETH_CLEAR_RADIANS,
  totalTimelineDurationSeconds,
  type PhonemeCue,
  type VisemeFrame,
} from "./viseme-timeline-drive.js";
import {
  applyVisemeWeights,
  JAW_TEETH_GAIN,
  lipVisemeWeights,
  type MorphTargetLike,
} from "./viseme-morph-apply.js";
import { applyPreparedJawDynamics } from "./prepared-jaw-dynamics.js";
import { applyPreparedLipDynamics } from "./viseme-lip-dynamics.js";
import { applyLipBoneRoundingToRoot } from "./lip-bone-rounding.js";
import { applyLipPurseToRoot } from "./lip-purse-rounding.js";
import { applyUpperLipRaiseToRoot } from "./upper-lip-raise.js";
export { JAW_TEETH_GAIN, LIP_VISEME_GAIN } from "./viseme-morph-apply.js";
export {
  attachBakedCuesToSpeech,
  bakedCuesDurationMs,
  loadBakedMouthCuesForUtterance,
  mouthCuesToPhonemeCues,
  type BakedMouthCuesLoad,
  type MouthCuesDocument,
} from "./viseme-baked-cues.js";
export { resolveMorphIndex } from "./viseme-morph-apply.js";
export { JAW_OPEN_TEETH_CLEAR_RADIANS, type PhonemeCue } from "./viseme-timeline-drive.js";
import { mapDialoguePhonemesToCues } from "./viseme-dwell.js";
import { dialogueRigIndex } from "./rig-index-scope.js";
export { mapDialoguePhonemeToArkit, mapDialoguePhonemesToCues } from "./viseme-dwell.js";

export type MorphRootLike = {
  traverse: (callback: (object: unknown) => void) => void;
  userData?: Record<string, unknown>;
};

export type NamedVisemeDriveResult = {
  activeTargetName: string | null;
  influence: number;
  weights: Record<string, number>;
  /** Jaw bone aperture from the driven frame (#552). */
  jawOpenRadians: number;
  /** Same frame as `jawOpenRadians`, scaled to 0–1 of the teeth-clear aperture. */
  jawFraction: number;
  availableTargets: string[];
  appliedMeshCount: number;
  /** How many `jaw` bones received the aperture rotation. */
  jawBonesTouched: number;
  frameIndex: number;
  frameCount: number;
  /**
   * Progress [0, 1] the frame was picked at — the value pickFrame actually saw. Evidence
   * consumers can align a morph reading to the drive's own position in the timeline (#723):
   * under headless WebGL load the rAF timestamp lags the sampler's readback clock by up to
   * ~500 ms, which made the plateau look ~3x earlier than it really began.
   */
  progress: number;
  /** Drive's clock (page performance.now(), ms) when the frame was picked; absent when the caller had no clock. */
  nowMs?: number;
};

type JawBoneLike = {
  name?: string;
  isBone?: boolean;
  type?: string;
  rotation: { x: number; y: number; z: number };
  userData?: Record<string, unknown>;
};

/**
 * Apply `jawOpenRadians` to every bone named `jaw` under the root (scene graph + skinned skeletons).
 * Rest local X is cached on first touch so silence restores the bind pose rather than stacking.
 * Axis: local X — MPFB/MakeHuman jaw hinge. Sign: positive X opens the mouth on the shipped Y-up rig.
 */
export function applyJawOpenToRoot(root: MorphRootLike, jawOpenRadians: number): number {
  const open = Number.isFinite(jawOpenRadians) ? jawOpenRadians : 0;
  const touched = new Set<JawBoneLike>();

  const consider = (bone: JawBoneLike | null | undefined): void => {
    if (!bone) return;
    const name = typeof bone.name === "string" ? bone.name : "";
    if (name !== "jaw" && name.toLowerCase() !== "jaw") return;
    if (touched.has(bone)) return;
    touched.add(bone);
    const ud = (bone.userData ??= {});
    if (typeof ud["openClinXrJawRestRotationX"] !== "number") {
      ud["openClinXrJawRestRotationX"] = bone.rotation.x;
    }
    bone.rotation.x = (ud["openClinXrJawRestRotationX"] as number) + open;
  };

  const index = dialogueRigIndex(root);
  if (index) {
    for (const node of index.nodes) {
      const candidate = node as unknown as JawBoneLike;
      if (candidate.isBone === true || candidate.type === "Bone") consider(candidate);
    }
    for (const skinned of index.skinnedMeshes) {
      for (const bone of skinned.skeleton?.bones ?? []) {
        consider(bone as unknown as JawBoneLike);
      }
    }
    // No skeleton.update(): WebGLRenderer updates each skeleton before drawing, and no CPU
    // reader consumes boneMatrices/boneTexture between this write and the render.
    return touched.size;
  }

  root.traverse((object) => {
    const node = object as JawBoneLike & {
      isSkinnedMesh?: boolean;
      skeleton?: { bones: JawBoneLike[]; update?: () => void };
    };
    const isBone = node.isBone === true || node.type === "Bone";
    if (isBone) consider(node);
    if (node.isSkinnedMesh && node.skeleton?.bones) {
      for (const bone of node.skeleton.bones) consider(bone);
      node.skeleton.update?.();
    }
  });

  return touched.size;
}

export type LiveVisemeInfluenceSample = {
  meshName: string;
  targetName: string;
  influence: number;
  index: number;
};

const availableTargetsByIndex = new WeakMap<object, string[]>();

export function collectMorphTargetNames(root: MorphRootLike): string[] {
  const index = dialogueRigIndex(root);
  if (index) {
    const hit = availableTargetsByIndex.get(index);
    if (hit) return hit;
    const names = new Set<string>();
    for (const mesh of index.morphMeshes) {
      const dict = (mesh as unknown as { morphTargetDictionary?: Record<string, number> })
        .morphTargetDictionary;
      if (!dict) continue;
      for (const name of Object.keys(dict)) {
        names.add(name);
      }
    }
    const sorted = [...names].sort();
    availableTargetsByIndex.set(index, sorted);
    return sorted;
  }
  const names = new Set<string>();
  root.traverse((object) => {
    const mesh = object as { morphTargetDictionary?: Record<string, number> } | null;
    const dict = mesh?.morphTargetDictionary;
    if (!dict) return;
    for (const name of Object.keys(dict)) {
      names.add(name);
    }
  });
  return [...names].sort();
}

function pickFrame(frames: readonly VisemeFrame[], progress: number): { frame: VisemeFrame; index: number } {
  if (frames.length === 0) {
    return { frame: { atSecond: 0, weights: {}, jawOpenRadians: 0 }, index: 0 };
  }
  const clamped = Math.min(1, Math.max(0, progress));
  if (clamped >= 1) {
    return { frame: frames[frames.length - 1]!, index: frames.length - 1 };
  }
  // Select by time through the cumulative dwell timeline: each frame owns its dwell band
  // [atSecond, atSecond + duration), so a long vowel holds the active shape far longer than a
  // stop closure instead of both owning exactly 1/N of the utterance.
  const total = totalTimelineDurationSeconds(frames);
  const t = clamped * total;
  let acc = 0;
  let index = frames.length - 1;
  for (let i = 0; i < frames.length; i += 1) {
    acc += frameDurationSeconds(frames, i);
    if (t < acc) {
      index = i;
      break;
    }
  }
  return { frame: frames[index]!, index };
}

function activeVisemeFromWeights(weights: Record<string, number>): { name: string | null; influence: number } {
  let name: string | null = null;
  let influence = 0;
  for (const [target, weight] of Object.entries(weights)) {
    if (!target.toLowerCase().startsWith("viseme_")) continue;
    if (weight > influence) {
      name = target;
      influence = weight;
    }
  }
  return { name, influence };
}

/**
 * Drive named viseme_* morphs on every mesh under root that has a morph dictionary.
 * Reads available target names from the live mesh graph; never invents names.
 * When `bakedCues` is supplied, the timeline is the bake's real Rhubarb timing instead of
 * the text-derived dwell model (#722); `phonemeSequence` then only supplies the no-cue fallback.
 */
type CachedDrivenFrame = {
  phonemes: readonly string[];
  progress: number;
  targets: readonly string[];
  bakedCues: readonly PhonemeCue[] | undefined;
  weights: Record<string, number>;
  jawOpenRadians: number;
  frameIndex: number;
  frameCount: number;
  activeName: string | null;
  activeInfluence: number;
};

// Last driven frame, reused when phonemes/progress/targets/cues are identical (the silent
// actor case: constant ["sil"], progress 0). Mesh writes still run every frame.
let drivenFrameCache: CachedDrivenFrame | null = null;

function sequencesEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function applyDialogueVisemeTimelineToRoot(
  root: MorphRootLike,
  input: {
    phonemeSequence: readonly string[];
    progress: number;
    bakedCues?: readonly PhonemeCue[];
    /** Clock time (ms) of this drive call, recorded for evidence alignment (#723). */
    nowMs?: number;
  },
): NamedVisemeDriveResult {
  const availableTargets = collectMorphTargetNames(root);
  const clampedProgress = Math.min(1, Math.max(0, input.progress));
  const effectivePhonemes = input.phonemeSequence.length > 0 ? input.phonemeSequence : ["sil"];
  const cached = drivenFrameCache;
  let weights: Record<string, number>;
  let jawOpenRadians: number;
  let frameIndex: number;
  let frameCount: number;
  let activeName: string | null;
  let activeInfluence: number;
  if (
    cached !== null
    && cached.progress === clampedProgress
    && cached.bakedCues === input.bakedCues
    && sequencesEqual(cached.phonemes, effectivePhonemes)
    && sequencesEqual(cached.targets, availableTargets)
  ) {
    weights = cached.weights;
    jawOpenRadians = cached.jawOpenRadians;
    frameIndex = cached.frameIndex;
    frameCount = cached.frameCount;
    activeName = cached.activeName;
    activeInfluence = cached.activeInfluence;
  } else {
    const cues =
      input.bakedCues && input.bakedCues.length > 0
        ? input.bakedCues
        : mapDialoguePhonemesToCues(effectivePhonemes);
    const { frames } = driveVisemeTimeline({ phonemes: cues, availableTargets });
    const { frame, index } = pickFrame(frames, clampedProgress);
    weights = frame.weights;
    jawOpenRadians = (frame.jawOpenRadians ?? 0) * JAW_TEETH_GAIN;
    frameIndex = index;
    frameCount = frames.length;
    const active = activeVisemeFromWeights(weights);
    activeName = active.name;
    activeInfluence = active.influence;
    drivenFrameCache = {
      phonemes: [...effectivePhonemes],
      progress: clampedProgress,
      targets: [...availableTargets],
      bakedCues: input.bakedCues,
      weights,
      jawOpenRadians,
      frameIndex,
      frameCount,
      activeName,
      activeInfluence,
    };
  }
  const jawFraction = Math.min(1, Math.max(0, jawOpenRadians / JAW_OPEN_TEETH_CLEAR_RADIANS));

  const morphMeshes = dialogueRigIndex(root)?.morphMeshes;
  let appliedMeshCount = 0;
  if (morphMeshes) {
    for (const mesh of morphMeshes) {
      const candidate = mesh as unknown as MorphTargetLike;
      if (!candidate.morphTargetDictionary || !candidate.morphTargetInfluences?.length) {
        continue;
      }
      applyVisemeWeights(candidate, lipVisemeWeights(candidate, weights));
      appliedMeshCount += 1;
    }
  } else {
    root.traverse((object) => {
      const mesh = object as MorphTargetLike | null;
      if (!mesh?.morphTargetDictionary || !mesh.morphTargetInfluences?.length) {
        return;
      }
      applyVisemeWeights(mesh, lipVisemeWeights(mesh, weights));
      appliedMeshCount += 1;
    });
  }
  const jawBonesTouched = applyJawOpenToRoot(root, jawOpenRadians);
  // Lip-bone rounding (#lipbones): O/U enveloped morph weights drive the
  // oris corner + midline bones; every other weight leaves the bind pose.
  applyLipBoneRoundingToRoot(root, weights);
  // Upper-lip raise on the direct path too: sil frames carry w_aa 0, so a
  // sil call after aa clears the raise even without the named-speech wrapper.
  applyUpperLipRaiseToRoot(root, weights);

  const active = { name: activeName, influence: activeInfluence };
  const result: NamedVisemeDriveResult = {
    activeTargetName: active.name,
    influence: active.influence,
    weights,
    jawOpenRadians,
    jawFraction,
    availableTargets,
    appliedMeshCount,
    jawBonesTouched,
    frameIndex,
    frameCount,
    progress: clampedProgress,
    ...(typeof input.nowMs === "number" ? { nowMs: input.nowMs } : {}),
  };

  if (root.userData) {
    root.userData["openClinXrNamedVisemeDrive"] = {
      ...result,
      claimScope: "mouth",
      notEvidenceFor: [
        "anatomy_bind_pose",
        "production_phoneme_timing",
        "validated_facial_animation",
        "clinical_affect_scoring",
      ],
    };
  }

  return result;
}

/**
 * Generated-drive scalar path: map a lip-sync weight to AA vs silence (named), never index 0.
 * When the mesh has no viseme_* targets, no-op (expression path owns openclinxr_*).
 */
export function applyGeneratedScalarVisemeToRoot(root: MorphRootLike, weight: number): NamedVisemeDriveResult {
  const clamped = Math.min(0.95, Math.max(0, Number.isFinite(weight) ? weight : 0));
  const phoneme = clamped > 0.25 ? "AA" : "sil";
  const result = applyDialogueVisemeTimelineToRoot(root, {
    phonemeSequence: [phoneme],
    progress: 0,
  });
  if (result.activeTargetName && clamped > 0 && clamped < 1) {
    // Scale the active viseme to the scalar openness; keep others at 0.
    const scaled: Record<string, number> = { ...result.weights };
    for (const name of Object.keys(scaled)) {
      scaled[name] = name === result.activeTargetName ? clamped : 0;
    }
    const scaledJaw = result.jawOpenRadians * clamped;
    const scaledMeshes = dialogueRigIndex(root)?.morphMeshes;
    if (scaledMeshes) {
      for (const mesh of scaledMeshes) {
        const candidate = mesh as unknown as MorphTargetLike;
        if (!candidate.morphTargetDictionary || !candidate.morphTargetInfluences?.length) continue;
        applyVisemeWeights(candidate, scaled);
      }
    } else {
      root.traverse((object) => {
        const mesh = object as MorphTargetLike | null;
        if (!mesh?.morphTargetDictionary || !mesh.morphTargetInfluences?.length) return;
        applyVisemeWeights(mesh, scaled);
      });
    }
    const jawBonesTouched = applyJawOpenToRoot(root, scaledJaw);
    // AA never rounds; rescaled weights carry no O/U drive, restoring rest.
    applyLipBoneRoundingToRoot(root, scaled);
    // Purse follows the same returned weights: AA/sil carry no O/U so this writes 0.
    applyLipPurseToRoot(root, scaled);
    return {
      ...result,
      weights: scaled,
      influence: clamped,
      jawOpenRadians: scaledJaw,
      jawFraction: Math.min(1, Math.max(0, scaledJaw / JAW_OPEN_TEETH_CLEAR_RADIANS)),
      jawBonesTouched,
    };
  }
  // Unscaled path (sil, or clamped 0 / >= 1): AA/sil carry no O/U, so this
  // writes 0 and clears any stale purse from a previous named O/U frame.
  applyLipPurseToRoot(root, result.weights);
  return result;
}

export type SpeechSlotLike = {
  root: MorphRootLike;
  activeSpeech?:
    | {
        phonemeSequence: readonly string[];
        startedAtMs: number;
        durationMs: number;
        /** Baked Rhubarb cue timeline loaded from the served cue files (#722), when one exists. */
        bakedCues?: readonly PhonemeCue[];
      }
    | undefined;
  /** Present source-media reader: absolute baked intervals. Absent keeps legacy wall progress. */
  mediaPositionSeconds?: () => number | null | undefined;
};

function silenceNamedVisemes(slot: SpeechSlotLike, nowMs: number): NamedVisemeDriveResult {
  const result = applyDialogueVisemeTimelineToRoot(slot.root, { phonemeSequence: ["sil"], progress: 0, nowMs });
  // Silence clears the purse morphs: every table key on baked O/U meshes is written 0.
  applyLipPurseToRoot(slot.root, result.weights);
  return result;
}

/**
 * Upper-lip raise for the driven frame (upper-incisor-show P2): the raise
 * reads w_aa off the same post-dynamics weights object the lip bones read,
 * so every applyNamedSpeechVisemes return path — including silence, which
 * clears the raise — routes through here.
 */
function withUpperLipRaise<T extends NamedVisemeDriveResult>(root: MorphRootLike, result: T): T {
  applyUpperLipRaiseToRoot(root, result.weights);
  return result;
}

function bakedCuesAdmissible(cues: readonly PhonemeCue[] | undefined): boolean {
  if (!cues?.length) return false;
  let end = Number.NEGATIVE_INFINITY;
  for (const cue of cues) {
    const duration = typeof cue.durationSeconds === "number" && Number.isFinite(cue.durationSeconds) ? cue.durationSeconds : Number.NaN;
    if (!Number.isFinite(cue.atSecond) || cue.atSecond < 0 || !Number.isFinite(duration) || duration <= 0) return false;
    if (cue.atSecond < end) return false;
    end = cue.atSecond + duration;
  }
  return true;
}

/**
 * Thin speech-path entry: phoneme timeline from active dialogue → named morph weights.
 * When `activeSpeech.bakedCues` is present, the baked timeline drives instead of the
 * text-derived dwell model (#722). When speech ends, callers should apply silence via
 * applyNamedSpeechVisemes({ root }) (which writes 0). Present mediaPositionSeconds uses absolute
 * baked intervals (gaps silence); invalid/null/NaN/infinity/negative/throw never wall-falls-back.
 */
export function applyNamedSpeechVisemes(slot: SpeechSlotLike, nowMs: number = performance.now()): NamedVisemeDriveResult {
  const speech = slot.activeSpeech;
  if (!speech?.phonemeSequence?.length) return withUpperLipRaise(slot.root, silenceNamedVisemes(slot, nowMs));
  if (typeof slot.mediaPositionSeconds === "function") {
    let media: number | null | undefined;
    try { media = slot.mediaPositionSeconds(); } catch { return withUpperLipRaise(slot.root, silenceNamedVisemes(slot, nowMs)); }
    if (media == null || typeof media !== "number" || !Number.isFinite(media) || media < 0) return withUpperLipRaise(slot.root, silenceNamedVisemes(slot, nowMs));
    const driveNowMs = media * 1000;
    if (!bakedCuesAdmissible(speech.bakedCues)) return withUpperLipRaise(slot.root, silenceNamedVisemes(slot, driveNowMs));
    const cue = speech.bakedCues?.find((entry) => {
      const duration = typeof entry.durationSeconds === "number" && Number.isFinite(entry.durationSeconds) ? entry.durationSeconds : 0;
      return media >= entry.atSecond && media < entry.atSecond + duration;
    });
    if (!cue) return withUpperLipRaise(slot.root, silenceNamedVisemes(slot, driveNowMs));
    const result = applyDialogueVisemeTimelineToRoot(slot.root, {
      phonemeSequence: [cue.phoneme], progress: 0, nowMs: driveNowMs,
      bakedCues: [{ phoneme: cue.phoneme, atSecond: 0, ...(typeof cue.durationSeconds === "number" ? { durationSeconds: cue.durationSeconds } : {}) }],
    });
    const driven = applyPreparedJawDynamics(applyPreparedLipDynamics(result, slot.root, speech.bakedCues, media), slot.root, speech.bakedCues, media, JAW_OPEN_TEETH_CLEAR_RADIANS, JAW_TEETH_GAIN, applyJawOpenToRoot);
    // Bones follow the dynamics-shaped weights (same envelope), not the pre-dynamics frame.
    applyLipBoneRoundingToRoot(slot.root, driven.weights);
    // Purse follows the same post-dynamics weights, beside the bones.
    applyLipPurseToRoot(slot.root, driven.weights);
    return withUpperLipRaise(slot.root, driven);
  }
  const progress = Math.min(1, Math.max(0, (nowMs - speech.startedAtMs) / Math.max(1, speech.durationMs)));
  const result = applyDialogueVisemeTimelineToRoot(slot.root, {
    phonemeSequence: speech.phonemeSequence, progress, nowMs,
    ...(speech.bakedCues && speech.bakedCues.length > 0 ? { bakedCues: speech.bakedCues } : {}),
  });
  const finalCue = speech.bakedCues?.[speech.bakedCues.length - 1];
  const endS = finalCue === undefined ? 0 : finalCue.atSecond + (finalCue.durationSeconds ?? 0);
  const wallDriven = applyPreparedJawDynamics(result, slot.root, speech.bakedCues, progress * endS, JAW_OPEN_TEETH_CLEAR_RADIANS, JAW_TEETH_GAIN, applyJawOpenToRoot);
  applyLipBoneRoundingToRoot(slot.root, wallDriven.weights);
  applyLipPurseToRoot(slot.root, wallDriven.weights);
  return withUpperLipRaise(slot.root, wallDriven);
}

/**
 * Live scene-graph sample: read morphTargetInfluences by dictionary name.
 * Used by capture page.evaluate — driver self-report is not accepted as evidence.
 */
export function sampleLiveVisemeInfluencesFromRoot(root: MorphRootLike): LiveVisemeInfluenceSample[] {
  const samples: LiveVisemeInfluenceSample[] = [];
  const visit = (mesh: {
    name?: string;
    morphTargetDictionary?: Record<string, number>;
    morphTargetInfluences?: number[];
  } | null): void => {
    const dict = mesh?.morphTargetDictionary;
    const influences = mesh?.morphTargetInfluences;
    if (!dict || !influences) return;
    for (const [targetName, index] of Object.entries(dict)) {
      if (!targetName.toLowerCase().startsWith("viseme_")) continue;
      if (typeof index !== "number" || index < 0 || index >= influences.length) continue;
      samples.push({
        meshName: typeof mesh.name === "string" ? mesh.name : "",
        targetName,
        influence: influences[index] ?? 0,
        index,
      });
    }
  };
  const index = dialogueRigIndex(root);
  if (index) {
    for (const mesh of index.morphMeshes) {
      visit(mesh as unknown as {
        name?: string;
        morphTargetDictionary?: Record<string, number>;
        morphTargetInfluences?: number[];
      });
    }
    return samples;
  }
  root.traverse((object) => {
    visit(object as {
      name?: string;
      morphTargetDictionary?: Record<string, number>;
      morphTargetInfluences?: number[];
    } | null);
  });
  return samples;
}
