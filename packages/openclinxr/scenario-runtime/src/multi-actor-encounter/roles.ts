import { getScheduledEventsDue, type ScheduledEvent } from "@openclinxr/domain";
import type { Scenario } from "@openclinxr/shared-schemas";

/** Ensemble turn owner: case cast mapped onto the three-role clock. */
export type EncounterRoleKind = "patient" | "parent" | "nurse";

export type EncounterRoleAssignment = ScheduledEvent & {
  role: EncounterRoleKind;
};

const ROLE_PRECEDENCE: Record<EncounterRoleKind, number> = { patient: 0, parent: 1, nurse: 2 };

/**
 * Deterministic final tie-break between simultaneous same-role events: UTF-16 code unit
 * order, never a locale. `localeCompare` with no locale argument collates by the host's
 * default locale — a case-insensitive collation sorts "a" before "Z" — so two events due
 * at the same second for the same role could sequence differently per machine and the
 * replay would diverge. The relational operators are specified as UTF-16 code unit order,
 * so "Z" (U+005A) precedes "a" (U+0061) on every runtime, in every locale.
 */
function compareEventIdsByCodeUnit(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

/**
 * Map a case actor onto the ensemble clock.
 * Unknown casts default to patient, matching the primary-actor default in station-state.
 */
export function encounterRoleForActorId(
  actorId: string,
  scenario: Pick<Scenario, "actors">,
): EncounterRoleKind {
  const actor = scenario.actors.find((entry) => entry.actorId === actorId);
  if (!actor || actor.role === "patient") {
    return "patient";
  }
  if (actor.role === "nurse") {
    return "nurse";
  }
  return "parent";
}

/** Due scheduled events annotated with case-defined role, ordered by second, role, then eventId in UTF-16 code unit order. */
export function getEncounterRolesDue(
  scenario: Pick<Scenario, "actors" | "eventSchedule">,
  atSecond: number,
  emittedEventIds: ReadonlySet<string>,
): EncounterRoleAssignment[] {
  return getScheduledEventsDue(scenario, atSecond, emittedEventIds)
    .map((event) => ({ ...event, role: encounterRoleForActorId(event.actorId, scenario) }))
    .sort(
      (left, right) =>
        left.atSecond - right.atSecond
        || ROLE_PRECEDENCE[left.role] - ROLE_PRECEDENCE[right.role]
        || compareEventIdsByCodeUnit(left.eventId, right.eventId),
    );
}
