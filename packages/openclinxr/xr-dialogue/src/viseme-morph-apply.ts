/**
 * Apply named viseme morph weights by dictionary lookup (#62).
 *
 * WHY: `main.ts` `applyGeneratedDriveViseme` (~8496) writes
 * `object.morphTargetInfluences[0] = weight` — index zero, no name resolution — so every
 * phoneme drives whichever target sits at index 0. #45's `driveVisemeTimeline` already
 * resolves phonemes to real viseme target *names*; this is the missing downstream that can
 * apply those weights onto the correct morph indices.
 *
 * #308 wiring: every requested name is resolved through `resolveMorphTarget` first —
 * identity-first (the Anny rail carries the canonical names), then the MPFB FACS alias map
 * for the library bodies, which carry `mouth-open` / `eyebrows-*-inner-up` instead of the
 * `openclinxr_*` / `viseme_*` spellings the runtime asks for. A miss stays a silent skip.
 *
 * Decisions recorded here (not locked by the brief):
 * - **Only write requested names.** Do not zero non-active viseme targets — callers that want
 *   exclusive activation (e.g. `driveVisemeTimeline`) already emit full maps with zeros.
 * - **Missing dictionary names are skipped** (partial GLBs / optional targets). No throw, no
 *   invent index.
 *
 * claimScope: mouth morph application only. notEvidenceFor anatomy / body proportions.
 */

import {
  cachedResolveMorphIndex,
  cachedResolveMorphTarget,
} from "./morph-dict-cache.js";

/** Morph target container: dictionary plus influences in three.js shape. */
export type MorphTargetLike = {
  morphTargetDictionary: Record<string, number>;
  morphTargetInfluences: number[];
};

/**
 * Resolve a canonical runtime morph name to a dictionary index on a given body, or undefined.
 * The single choke-point for morph-name resolution in the ui-xr runtime (#308).
 */
export function resolveMorphIndex(
  dict: Record<string, number>,
  canonicalName: string,
): number | undefined {
  return cachedResolveMorphIndex(dict, canonicalName);
}

/**
 * #730: accumulate the first per-mesh resolution of each canonical name onto `acc` (null until a
 * mesh under the root resolves it). The viseme-drive capture records the result in
 * mouth-open-channel.json so the runtime's own alias resolution is attested, not re-derived.
 */
export function collectResolvedMorphTargets(
  dict: Record<string, number>,
  acc: Record<string, string | null>,
): void {
  for (const canonical of Object.keys(acc)) {
    if (acc[canonical] !== null) continue;
    const resolved = cachedResolveMorphTarget(dict, canonical);
    if (resolved !== null) acc[canonical] = resolved;
  }
}

/**
 * Write each named weight to the morph index its name maps to in `morphTargetDictionary`.
 * Index 0 is never privileged: only written when a requested name resolves to 0.
 */
/**
 * #460 — cap FACS `mouth-open` at 0.3: the last weight where the parent's face survives.
 * Graded from #459's sweep (`mouth-open-sweep-sheet.png`, graded twice): 0.3 ACCEPTABLE,
 * 0.6 DEGRADING, 1.0 UNACCEPTABLE. The shipped parent carries no `viseme_AA`, so the runtime's
 * AA maps onto `mouth-open`; without this cap a full-weight AA request renders the unacceptable
 * cell. Only the swept target is capped — capping unmeasured targets would be inventing
 * thresholds (#460 NOT TESTED). Applied on the RESOLVED name, so a direct `mouth-open` request
 * and the `viseme_AA` alias both land at the cap.
 */
export const MOUTH_OPEN_CAP = 0.3;
const CAPPED_FACS_TARGET = "mouth-open";

/** Write each named weight to the morph index its name maps to, skipping missing names. */
export function applyVisemeWeights(
  target: MorphTargetLike,
  weights: Record<string, number>,
): void {
  const dict = target.morphTargetDictionary;
  const influences = target.morphTargetInfluences;
  if (!dict || !influences || influences.length === 0) {
    return;
  }

  for (const [name, weight] of Object.entries(weights)) {
    const resolved = cachedResolveMorphTarget(dict, name);
    if (resolved === null) {
      continue;
    }
    const index = dict[resolved];
    if (typeof index !== "number" || !Number.isInteger(index)) {
      continue;
    }
    if (index < 0 || index >= influences.length) {
      continue;
    }
    const numeric = Number(weight);
    if (!Number.isFinite(numeric)) {
      continue;
    }
    const clamped = Math.min(1, Math.max(0, numeric));
    influences[index] = resolved === CAPPED_FACS_TARGET ? Math.min(MOUTH_OPEN_CAP, clamped) : clamped;
  }
}

/** Half strength on a viseme_* key. Teeth meshes use JAW_TEETH_GAIN; other meshes use LIP_VISEME_GAIN. */
export const LIP_VISEME_GAIN = 0.5;
/** Teeth-mesh viseme gain: fitted teeth follow the body viseme at half strength. */
export const JAW_TEETH_GAIN = 0.5;
/**
 * Contact class: consonants produced by articulatory contact (PP bilabial,
 * FF labiodental, TH dental). These run at full gain: contact sounds cannot
 * be produced without contact. Every other viseme_* key keeps the mesh
 * half-gain above. Module-local mirror of the sampler's set in
 * viseme-lip-dynamics.ts (kept unexported; this module cannot import it
 * without a dependency cycle).
 */
const CONTACT_VISEMES = new Set(["pp", "ff", "th"]);

function isContactViseme(resolved: string | null, requested: string): boolean {
  const tokens = [resolved ?? "", requested].map((name) => {
    const lower = name.toLowerCase();
    return lower.startsWith("viseme_") ? lower.slice("viseme_".length) : lower;
  });
  return tokens.some((token) => CONTACT_VISEMES.has(token));
}

/** Scale requested viseme weights to per-mesh gains: contact visemes at full gain, vowels at half. */
export function lipVisemeWeights(
  mesh: MorphTargetLike & { name?: string },
  weights: Record<string, number>,
): Record<string, number> {
  const name = typeof mesh.name === "string" ? mesh.name.toLowerCase() : "";
  const visemeGain = name.includes("teeth") ? JAW_TEETH_GAIN : LIP_VISEME_GAIN;
  const scaled: Record<string, number> = {};
  for (const [key, weight] of Object.entries(weights)) {
    const resolved = cachedResolveMorphTarget(mesh.morphTargetDictionary, key);
    const gain = isContactViseme(resolved, key)
      ? 1
      : (resolved?.toLowerCase().startsWith("viseme_") ? visemeGain : 1);
    scaled[key] = weight * gain;
  }
  return scaled;
}

type LipPlanEntry = { key: string; index: number | undefined; gain: number; capped: boolean };
const lipPlans = new WeakMap<Record<string, number>, Map<string, LipPlanEntry[]>>();

function lipPlanFor(
  dict: Record<string, number>,
  teeth: boolean,
  keys: readonly string[],
): LipPlanEntry[] {
  let bySig = lipPlans.get(dict);
  if (!bySig) {
    bySig = new Map();
    lipPlans.set(dict, bySig);
  }
  const sig = `${teeth ? 1 : 0}:${keys.join("\n")}`;
  const hit = bySig.get(sig);
  if (hit) return hit;
  const visemeGain = teeth ? JAW_TEETH_GAIN : LIP_VISEME_GAIN;
  const plan: LipPlanEntry[] = keys.map((key) => {
    const resolved = cachedResolveMorphTarget(dict, key);
    const gain = isContactViseme(resolved, key)
      ? 1
      : (resolved?.toLowerCase().startsWith("viseme_") ? visemeGain : 1);
    const raw = resolved === null ? undefined : dict[resolved];
    const index = typeof raw === "number" && Number.isInteger(raw) ? raw : undefined;
    return { key, index, gain, capped: resolved === CAPPED_FACS_TARGET };
  });
  bySig.set(sig, plan);
  return plan;
}

/**
 * Fused lipVisemeWeights + applyVisemeWeights: identical influences with
 * one keys pass and no intermediate object. Later colliding keys win, as before.
 */
export function applyLipVisemeWeights(
  mesh: MorphTargetLike & { name?: string },
  weights: Record<string, number>,
): void {
  const dict = mesh.morphTargetDictionary;
  const influences = mesh.morphTargetInfluences;
  if (!dict || !influences || influences.length === 0) return;
  const keys = Object.keys(weights);
  if (keys.length === 0) return;
  const name = typeof mesh.name === "string" ? mesh.name.toLowerCase() : "";
  const plan = lipPlanFor(dict, name.includes("teeth"), keys);
  for (let i = 0; i < plan.length; i += 1) {
    const entry = plan[i]!;
    if (entry.index === undefined) continue;
    if (entry.index < 0 || entry.index >= influences.length) continue;
    const scaled = (weights[entry.key] as number) * entry.gain;
    const numeric = Number(scaled);
    if (!Number.isFinite(numeric)) continue;
    const clamped = Math.min(1, Math.max(0, numeric));
    influences[entry.index] = entry.capped ? Math.min(MOUTH_OPEN_CAP, clamped) : clamped;
  }
}
