import type { ScenarioActorCast } from "./actor-casting.js";

/**
 * Who a scenario's cast puts in each runtime slot.
 *
 * The bundle builder used to hardcode ED literals for every case, so selecting any other scenario
 * staged the ED cast while the runtime merely recorded a scenario_mismatch. Measured 2026-09-09 on
 * the loaded humanoid in ui-xr: navigating to clinic_knee_pain_return_to_play_v1 staged
 * patient_robert_hayes_v1, which made the brief's §7 step 2 authored control unreachable because
 * the clinic case is the only one authoring a plantOffsetMeters.
 *
 * The cast table is the SSOT for who plays what; a consumer that hardcodes an actor id has
 * silently forked it. Roles come as a LIST because the same slot is cast differently across cases:
 * the ED cast fills the clinical slot with a `nurse`, the clinic cast with a `medical_assistant`.
 *
 * Only the required patient slot retains an ED fallback for malformed legacy casts. Optional
 * clinical/family slots do not: inventing ED staff or a spouse creates a visible non-case actor.
 */
export function castActorIdForRoles(
  cast: readonly ScenarioActorCast[],
  roles: readonly string[],
  fallbackActorId: string,
): string {
  return cast.find((entry) => roles.includes(entry.role))?.actorId ?? fallbackActorId;
}

export type BundleCastActorIds = {
  patientActorId: string;
  clinicalActorId: string;
  familyActorId: string;
  /**
   * The FOURTH slot. `RUNTIME_SLOT_KINDS` has always had `additional_cast`
   * (xr-runtime-state/src/runtime-actor-slots.ts:19-24) and the staging code has always read it
   * (actor-staging.ts:267), but the bundle supplied only three actors, so it was never filled.
   *
   * A physician takes it first, because a physician is the one role the brief names in step 3 and
   * the one a case cannot express any other way. Otherwise the first cast actor that no other slot
   * claimed. Empty when the cast has nothing left over.
   */
  additionalActorId: string;
};

/** The three slots the local encounter bundle stages, resolved from one cast table. */
export function resolveBundleCastActorIds(cast: readonly ScenarioActorCast[]): BundleCastActorIds {
  return {
    patientActorId: castActorIdForRoles(cast, ["patient"], "patient_robert_hayes_v1"),
    clinicalActorId: castActorIdForRoles(cast, ["nurse", "medical_assistant"], ""),
    familyActorId: castActorIdForRoles(cast, ["family", "family_member"], ""),
    additionalActorId: additionalCastActorId(cast),
  };
}

/**
 * Who fills `additional_cast`: the physician if one is cast, otherwise the first actor no other
 * slot took, otherwise nobody.
 *
 * Physician-first is not a tiebreak, it is the brief's requirement. Measured 2026-09-09,
 * `ward_delirium_med_rec_v1` casts four — patient, family, physician and nurse — and the clinical
 * slot takes `nurse` by role order, so without this the physician is the one dropped and a learner
 * meets a ward nurse where the case wrote a senior resident.
 */
function additionalCastActorId(cast: readonly ScenarioActorCast[]): string {
  const taken = new Set([
    castActorIdForRoles(cast, ["patient"], ""),
    castActorIdForRoles(cast, ["nurse", "medical_assistant"], ""),
    castActorIdForRoles(cast, ["family", "family_member"], ""),
  ]);
  const physician = cast.find((entry) => entry.role === "physician" && !taken.has(entry.actorId));
  if (physician) return physician.actorId;
  return cast.find((entry) => !taken.has(entry.actorId))?.actorId ?? "";
}
