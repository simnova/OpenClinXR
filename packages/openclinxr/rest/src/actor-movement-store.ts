/**
 * PHY12 fix 9/11: shared in-memory state for exam movements started by
 * /actor-response. The map lives on ApiAppContext so the session routes
 * (which own end-encounter) can drop a session's finished movements when
 * the session ends; finished entries also expire after ACTOR_MOVEMENT_TTL_MS.
 */
import type { ExamMovementId } from "@rest-lib/exam-request-detection";
import type { ResolvedActorMovement } from "@rest-lib/motion-service";

export const ACTOR_MOVEMENT_TTL_MS = 120_000;

export interface PendingActorMovementEntry {
  stationRunId: string;
  actorId: string;
  movementId: ExamMovementId;
  promise: Promise<ResolvedActorMovement>;
  /** Set when the job settles; expiry counts from here. */
  settledAtMs: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** PHY12 fix 10: side remembered only once this movement is delivered by GET. */
  deliveredSide?: "left" | "right";
}

export function dropActorMovementsForSession(
  entries: Map<string, PendingActorMovementEntry>,
  stationRunId: string,
): void {
  for (const [refId, entry] of entries) {
    if (entry.stationRunId !== stationRunId) continue;
    if (entry.timer !== null) clearTimeout(entry.timer);
    entries.delete(refId);
  }
}

/**
 * PHY12 fix 9: deterministic per-request seed from session, actor and the
 * request's count within that session+actor. The same request replayed in
 * the same session gets the same seed; successive requests differ.
 */
export function actorMovementSeed(stationRunId: string, actorId: string, count: number): number {
  const text = `${stationRunId}:${actorId}:${count}`;
  let hash = 2_166_136_261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0) % 2_000_000_000;
}
