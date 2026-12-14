/** Deterministic fixed-step follower for prepared canonical viseme weights. */
import { driveVisemeTimeline, type PhonemeCue } from "./viseme-timeline-drive.js";
import { applyVisemeWeights, lipVisemeWeights, type MorphTargetLike } from "./viseme-morph-apply.js";
import { compensatedSampleTimeS } from "./prepared-cue-lead.js";
import { dialogueRigIndex } from "./rig-index-scope.js";
import { contactEnvelope } from "./contact-envelope.js";

const STEP_S = 1 / 240;
const NATURAL_FREQUENCY = 14;
const SHORT_CUE_S = 0.1;
const BILABIAL = "PP";
/**
 * Contact class: consonants produced by articulatory contact (PP bilabial,
 * FF labiodental, TH dental; OVR spellings on the prepared path). Contact
 * sounds cannot be produced without contact, so these cues run at full
 * target: intensity is 1 by construction (this path applies no intensity
 * scaling to any cue, vowels unchanged) and short-cue coarticulation
 * reduction does not apply.
 */
const CONTACT = new Set(["PP", "FF", "TH"]);
/**
 * FF PP-blend gain (U1: K = 0 — the frontal render shows the shipped FF
 * morph already places the upper incisors on the lower lip; blending PP
 * over it re-seals the aperture and hides the crowns. K = 0 keeps the pure
 * FF drive so F frames show upper crowns with no lower teeth. Under the FF
 * contact envelope the drive blends in viseme_PP at K * ffEnvelope and caps
 * FF at 1 - PP so the pair stays in [0,1]. Vowel-only tracks never engage
 * (ffPeak = 0). Step3 capture sweep {0, 0.25, 0.5, 0.75, 1} in both views;
 * K = 0 shows the most upper crown (3421 px mouth-front) with lower 0 and
 * the lip touching the incisors; higher K seals the crowns away.
 */
export const FF_PP_BLEND_K = 0;

type WeightFrame = { atSecond: number; durationSeconds?: number; weights: Record<string, number> };
type State = { tick: number; weights: Record<string, number>; velocity: Record<string, number> };
type Root = { traverse: (callback: (object: unknown) => void) => void; userData?: Record<string, unknown> };
type Result = { weights: Record<string, number>; availableTargets: string[] };

function clamp(value: number): number { return Math.max(0, Math.min(1, value)); }
function smoothstep(value: number): number { const x = clamp(value); return x * x * (3 - 2 * x); }

function cueAt(cues: readonly PhonemeCue[], timeS: number): number {
  return cues.findIndex((cue) => timeS >= cue.atSecond && timeS < cue.atSecond + (cue.durationSeconds ?? 0));
}

function keysFor(frames: readonly WeightFrame[]): string[] {
  return [...new Set(frames.flatMap((frame) => Object.keys(frame.weights)))].sort();
}

function targetWeights(cues: readonly PhonemeCue[], frames: readonly WeightFrame[], keys: readonly string[], timeS: number): Record<string, number> {
  const index = cueAt(cues, timeS); const cue = index < 0 ? undefined : cues[index]; const frame = index < 0 ? undefined : frames[index];
  if (!cue || !frame) return Object.fromEntries(keys.map((key) => [key, 0]));
  const duration = cue.durationSeconds ?? 0;
  const own = frame.weights;
  const previous = frames[index - 1]?.weights ?? own;
  const next = frames[index + 1]?.weights ?? own;
  const contact = cue !== undefined && CONTACT.has(cue.phoneme);
  const dominance = contact ? 1 : (duration < SHORT_CUE_S ? smoothstep(duration / SHORT_CUE_S) : 1);
  const closure = cue.phoneme === BILABIAL ? 1 : -1;
  return Object.fromEntries(keys.map((key) => {
    const blended = (own[key] ?? 0) * dominance + (((previous[key] ?? 0) + (next[key] ?? 0)) / 2) * (1 - dominance);
    if (closure < 0) return [key, blended];
    return [key, own[key] === 1 ? Math.max(blended, closure) : Math.min(blended, 1 - closure)];
  }));
}

export type LipDynamicsSample = { weights: Record<string, number>; cueIndex: number; hardClosure: boolean };

export function createLipDynamicsSampler(cues: readonly PhonemeCue[], frames: readonly WeightFrame[]) {
  const keys = keysFor(frames);
  let state: State = { tick: 0, weights: Object.fromEntries(keys.map((key) => [key, 0])), velocity: Object.fromEntries(keys.map((key) => [key, 0])) };
  const reset = () => { state = { tick: 0, weights: Object.fromEntries(keys.map((key) => [key, 0])), velocity: Object.fromEntries(keys.map((key) => [key, 0])) }; };
  const advance = () => {
    const timeS = (state.tick + 0.5) * STEP_S;
    const target = targetWeights(cues, frames, keys, timeS);
    const h = STEP_S;
    for (const key of keys) {
      const velocity = (state.velocity[key] ?? 0) + (NATURAL_FREQUENCY ** 2 * ((target[key] ?? 0) - (state.weights[key] ?? 0)) - 2 * NATURAL_FREQUENCY * (state.velocity[key] ?? 0)) * h;
      state.velocity[key] = velocity; state.weights[key] = clamp((state.weights[key] ?? 0) + velocity * h);
    }
    state.tick += 1;
  };
  const sample = (timeS: number): LipDynamicsSample => {
    if (!Number.isFinite(timeS) || timeS < 0) throw new Error("invalid-lip-dynamics-sample-time");
    const targetTick = Math.floor(timeS / STEP_S + 1e-9); if (targetTick < state.tick) reset(); while (state.tick < targetTick) advance();
    const index = cueAt(cues, timeS); const cue = cues[index];
    return { weights: { ...state.weights }, cueIndex: index, hardClosure: cue?.phoneme === BILABIAL && timeS >= cue.atSecond + (cue.durationSeconds ?? 0) / 2 };
  };
  return Object.freeze({ sample, reset, fixedStepS: STEP_S, naturalFrequency: NATURAL_FREQUENCY, shortCueThresholdS: SHORT_CUE_S });
}

export function applyPreparedLipDynamics<T extends Result>(result: T, root: Root, cues: readonly PhonemeCue[] | undefined, timeS: number): T {
  if (!cues?.length) return result;
  const frames = driveVisemeTimeline({ phonemes: cues, availableTargets: result.availableTargets }).frames;
  // Per-channel lead: ordinary lip tau = 2/w (w = NATURAL_FREQUENCY); PP
  // keeps 0 lead and FF/TH keep D/X (prepared-cue-lead.ts, unchanged). The
  // contact SHAPE no longer comes from a hurried follower or a snap: the
  // anticipatory symmetric envelope below (media time) carries it, and the
  // relaxed prefetch lets the follower meet the contact smoothly.
  const ordinaryLeadS = 2 / NATURAL_FREQUENCY;
  const sample = createLipDynamicsSampler(cues, frames).sample(compensatedSampleTimeS(cues, timeS, "lip", ordinaryLeadS, STEP_S));
  const weights = { ...sample.weights };
  const contactPeakByKey = new Map<string, number>();
  cues.forEach((cue, index) => {
    if (!CONTACT.has(cue.phoneme)) return;
    const key = Object.keys(weights).find((name) => name.toLowerCase() === `viseme_${cue.phoneme.toLowerCase()}`);
    if (!key) return;
    const own = frames[index]?.weights[key] ?? 0;
    const shaped = own * contactEnvelope(timeS, cue.atSecond, cue.atSecond + (cue.durationSeconds ?? 0));
    if (shaped > (weights[key] ?? 0)) weights[key] = shaped;
    const peak = contactEnvelope(timeS, cue.atSecond, cue.atSecond + (cue.durationSeconds ?? 0));
    contactPeakByKey.set(key, Math.max(contactPeakByKey.get(key) ?? 0, peak));
  });
  // Neighbour suppression under the contact plateau: the envelope carries
  // the contact peak (max above) but leaves vowel follower residue blended
  // onto it (PP=1 with E~0.6 holds the lips ~2mm apart at HEAD). Attenuate
  // every key that is not an active contact target by (1-peak), where peak
  // is the max contact envelope at this media time. Vowel-only tracks have
  // peak 0, so the path is bit-identical there. The bound holds because both
  // factors move <=0.25 per 30fps frame.
  let contactPeak = 0;
  for (const peak of contactPeakByKey.values()) contactPeak = Math.max(contactPeak, peak);
  if (contactPeak > 0) {
    const hold = 1 - contactPeak;
    for (const key of Object.keys(weights)) {
      if ((contactPeakByKey.get(key) ?? 0) > 0) continue;
      weights[key] = (weights[key] ?? 0) * hold;
    }
  }
  // FF PP blend: under the FF envelope peak the drive carries PP at
  // K * ffPeak and caps FF at 1 - PP (U1: K = 0, so the pure FF morph
  // drives and F frames show the upper crowns on the lower lip).
  // Applied after suppression (PP is a non-contact key under FF and would
  // otherwise be attenuated away). Both factors move <= 0.25 per 30 fps
  // frame (envelope bound, K <= 1), so the ramp gate holds; the min() cap is
  // continuous (branches meet at the switch) with slope bounded by the max
  // of the two branches.
  let ffPeak = 0;
  for (const cue of cues) {
    if (cue.phoneme !== "FF") continue;
    const peak = contactEnvelope(timeS, cue.atSecond, cue.atSecond + (cue.durationSeconds ?? 0));
    if (peak > ffPeak) ffPeak = peak;
  }
  if (ffPeak > 0) {
    const ffKey = Object.keys(weights).find((name) => name.toLowerCase() === "viseme_ff");
    const ppKey = Object.keys(weights).find((name) => name.toLowerCase() === "viseme_pp");
    if (ffKey !== undefined && ppKey !== undefined) {
      const ppBlend = FF_PP_BLEND_K * ffPeak;
      weights[ppKey] = Math.max(weights[ppKey] ?? 0, ppBlend);
      weights[ffKey] = Math.min(weights[ffKey] ?? 0, 1 - (weights[ppKey] ?? 0));
    }
  }
  const shapedSample = { ...sample, weights };
  const writeMesh = (mesh: MorphTargetLike & { name?: string }): void => {
    if (mesh.morphTargetDictionary && mesh.morphTargetInfluences?.length) {
      applyVisemeWeights(mesh, lipVisemeWeights(mesh, shapedSample.weights));
    }
  };
  const lipIndex = dialogueRigIndex(root as unknown as { traverse: (callback: (object: unknown) => void) => void; isObject3D?: unknown });
  if (lipIndex) {
    for (const mesh of lipIndex.morphMeshes) writeMesh(mesh as unknown as MorphTargetLike & { name?: string });
  } else {
    root.traverse((object) => { writeMesh(object as MorphTargetLike & { name?: string }); });
  }
  const next = { ...result, weights };
  if (root.userData?.["openClinXrNamedVisemeDrive"] && typeof root.userData["openClinXrNamedVisemeDrive"] === "object") root.userData["openClinXrNamedVisemeDrive"] = { ...root.userData["openClinXrNamedVisemeDrive"], ...next, lipDynamics: "canonical_ovr_fixed_step_critical_follower", lipDynamicsSample: shapedSample };
  return next;
}

export const lipDynamicsConstants = Object.freeze({ fixedStepS: STEP_S, naturalFrequency: NATURAL_FREQUENCY, timeConstantS: 1 / NATURAL_FREQUENCY, shortCueThresholdS: SHORT_CUE_S, ppClosureCompletePhase: 0 });
