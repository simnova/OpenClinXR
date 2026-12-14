import { Mesh } from "three";
import type { Group } from "three";
import { actorRigIndex, cachedDictLowerSet } from "@openclinxr/xr-dialogue/package-viseme";

/** Animation-loop clock stamped on the root. Absent callers stay on frame 0. */
export function speechFrameNowMs(root: Group): number {
  const clock = root.userData["openClinXrSpeechNowMs"];
  return typeof clock === "number" ? clock : 0;
}

/** Jaw fraction from the named phoneme frame, or the coarse fallback when no frame was written. */
export function namedJawFraction(root: Group, fallback: number): number {
  const jawFraction = (root.userData["openClinXrNamedVisemeDrive"] as { jawFraction?: number } | undefined)?.jawFraction;
  return typeof jawFraction === "number" ? jawFraction : fallback;
}

/**
 * Lip-seal drive: the named viseme_PP never seals on this body, so closed
 * visemes (PP/sil/rest/closed) zero every viseme_* except viseme_sil, then pin
 * FACS `mouth-compression` (AU24) to 1 and shut FACS `mouth-open` to 0.
 * Open frames clear a leftover mouth-compression to 0 and leave viseme_* alone.
 * Jaw aperture is the named phoneme writer. This seal does not rotate the jaw.
 */

const SEALED = new Set(["pp", "sil", "silence", "rest", "closed"]);

function isSealedToken(token: string | null | undefined): boolean {
  if (!token) return false;
  const lower = token.trim().toLowerCase();
  const bare = lower.startsWith("viseme_") ? lower.slice("viseme_".length) : lower;
  return SEALED.has(bare);
}

type SealPlan = {
  keyCount: number;
  sealIndex: number | undefined;
  elevIndex: number | undefined;
  visemeIndices: number[];
  openIndices: number[];
};

const sealPlans = new WeakMap<Record<string, number>, SealPlan>();

function sealPlanFor(dict: Record<string, number>): SealPlan {
  const keys = Object.keys(dict);
  const hit = sealPlans.get(dict);
  if (hit && hit.keyCount === keys.length) return hit;
  const visemeIndices: number[] = [];
  const openIndices: number[] = [];
  for (const name of keys) {
    const value = dict[name];
    if (typeof value !== "number" || !Number.isInteger(value)) continue;
    if (name.startsWith("viseme_") && name !== "viseme_sil") visemeIndices.push(value);
    const lower = name.toLowerCase();
    if (lower === "mouth-open" || lower === "openclinxr_mouth_open" || lower === "mouthopen") {
      openIndices.push(value);
    }
  }
  const sealRaw = dict["mouth-compression"];
  const elevRaw = dict["mouth-elevation"];
  const plan: SealPlan = {
    keyCount: keys.length,
    sealIndex: typeof sealRaw === "number" && Number.isInteger(sealRaw) ? sealRaw : undefined,
    elevIndex: typeof elevRaw === "number" && Number.isInteger(elevRaw) ? elevRaw : undefined,
    visemeIndices,
    openIndices,
  };
  sealPlans.set(dict, plan);
  return plan;
}

export function applyLipSealForClosedViseme(
  root: Group,
  viseme: string | null | undefined,
  activeTargetName: string | null | undefined,
  openness = 0,
): void {
  // Hoisted per-call inputs: the tokens are frame-global, only the
  // dictionary-membership test varies per mesh.
  const activeIsViseme = typeof activeTargetName === "string"
    && activeTargetName.toLowerCase().startsWith("viseme_");
  const activeLower = typeof activeTargetName === "string" ? activeTargetName.toLowerCase() : null;
  const sealedByViseme = isSealedToken(viseme);
  const sealedByActive = isSealedToken(activeTargetName);
  const writeMesh = (object: Mesh): void => {
    if (!(object instanceof Mesh)) return;
    const dict = object.morphTargetDictionary;
    const influences = object.morphTargetInfluences;
    if (!dict || !influences) return;
    // Same decision as the old isSealedFrame: a real viseme_* on this mesh
    // lets the named target win; a phantom name falls back to both tokens.
    const sealed = activeIsViseme && activeLower !== null
      ? (cachedDictLowerSet(dict).has(activeLower) ? sealedByActive : (sealedByViseme || sealedByActive))
      : (sealedByViseme || sealedByActive);
    const plan = sealPlanFor(dict);
    if (sealed) {
      const elevIndex = plan.elevIndex;
      if (elevIndex !== undefined && elevIndex >= 0 && elevIndex < influences.length) {
        influences[elevIndex] = 0;
      }
    }
    const sealIndex = plan.sealIndex;
    if (sealIndex === undefined) return;
    if (sealIndex < 0 || sealIndex >= influences.length) return;
    if (!sealed) {
      influences[sealIndex] = 0;
      return;
    }
    for (const index of plan.visemeIndices) {
      if (index < 0 || index >= influences.length) continue;
      influences[index] = 0;
    }
    // Upper-lip raise (upper-incisor-show P2): the named drive writes
    // mouth-elevation from w_aa, and the seal zeroes viseme_aa after it,
    // so a sealed frame must also clear the raise — else the lip stays up.
    if (plan.elevIndex !== undefined && plan.elevIndex >= 0 && plan.elevIndex < influences.length) {
      influences[plan.elevIndex] = 0;
    }
    influences[sealIndex] = 1.0;
    const clamped = Math.min(1, Math.max(0, openness));
    const cap = clamped * 0.3;
    for (const openIndex of plan.openIndices) {
      if (openIndex < 0 || openIndex >= influences.length) continue;
      influences[openIndex] = Math.min(influences[openIndex] ?? 0, cap);
    }
  };
  const sealIndexRoot = actorRigIndex(root);
  if (sealIndexRoot) {
    for (const mesh of sealIndexRoot.morphMeshes) writeMesh(mesh as unknown as Mesh);
    return;
  }
  root.traverse((object) => {
    writeMesh(object as Mesh);
  });
}
