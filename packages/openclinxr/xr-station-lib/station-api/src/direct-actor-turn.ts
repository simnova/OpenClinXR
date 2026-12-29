/**
 * PHY10/PHY12: one direct (non-sync) learner utterance turn.
 *
 * Sends the sentence to POST /sessions/:id/actor-response for the addressed
 * actor. As soon as that answer is there, the exam movement fetch starts in
 * parallel with speaking the reply (PHY12 fix 1): speaking never waits for
 * the movement, and a slow or failed movement never changes the reply. A
 * 202 pending answer is polled every 500 ms for at most 6 s, then reported
 * as state "none" with reason "late" (fix 2). The fetched clip is checked
 * with validateActorMovementResponse. PHY11: a checked clip is handed to
 * `onMovementClip` (the player) with the actor id; this function still
 * returns only a summary, never technical text for the learner.
 * The summary is evidence for window.__openClinXrActorMovement (fix 3); it is
 * never shown to the learner.
 */

import type { StationApiClient } from "./api-client.js";
import {
  type ActorMovementSummary,
  type ValidatedActorMovementClip,
  validateActorMovementResponse,
} from "@xr-station-lib/actor-movement";

export interface DirectActorTurnDeps {
  client: Pick<StationApiClient, "requestActorResponse" | "getActorMovement">;
  stationRunId: string;
  actorId: string;
  text: string;
  atSecond: number;
  /** Existing reply path (caption + speech). Runs in parallel with the movement fetch. */
  speak(input: { actorId: string; caption: string; response: unknown }): Promise<void> | void;
  /** Shows a plain notice from the API that nobody in the room says (child safety). */
  notice(text: string): void;
  /** Poll interval for a 202 pending movement. Default 500 ms. */
  movementPollIntervalMs?: number;
  /** Total polling budget for a pending movement. Default 6000 ms. */
  movementPollTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /**
   * PHY11: hands the CHECKED clip (and the addressed actor id) to the movement
   * player. Called exactly once per validated live/fallback clip, in parallel
   * with speaking. The return value is recorded on the movement summary.
   */
  onMovementClip?: (input: {
    actorId: string;
    movementId: string | null;
    clip: ValidatedActorMovementClip;
  }) => { playback: "playing" | "refused"; reason?: string };
}

export interface DirectActorTurnResult {
  caption: string | undefined;
  /** Settles on its own and never rejects; the caller does not have to wait for it. */
  movement: Promise<ActorMovementSummary>;
}

const DEFAULT_POLL_INTERVAL_MS = 500;
const DEFAULT_POLL_TIMEOUT_MS = 6000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function captionFromResponse(response: unknown): string | undefined {
  if (!isRecord(response)) return undefined;
  const fromResponse = isRecord(response["response"]) ? response["response"]["text"] : undefined;
  if (typeof fromResponse === "string" && fromResponse.trim() !== "") return fromResponse.trim();
  const fromPlan = isRecord(response["actorTurnPlan"]) ? response["actorTurnPlan"]["spokenText"] : undefined;
  return typeof fromPlan === "string" && fromPlan.trim() !== "" ? fromPlan.trim() : undefined;
}

type MovementRef = { id: string | null; refId: string | null; state: string; reason?: string };

function movementRefFromResponse(response: unknown): MovementRef {
  if (!isRecord(response) || !isRecord(response["movement"])) {
    return { id: null, refId: null, state: "none", reason: "no_movement_field" };
  }
  const movement = response["movement"];
  return {
    id: typeof movement["id"] === "string" ? movement["id"] : null,
    refId: typeof movement["refId"] === "string" ? movement["refId"] : null,
    state: typeof movement["state"] === "string" ? movement["state"] : "none",
    ...(typeof movement["reason"] === "string" ? { reason: movement["reason"] } : {}),
  };
}

async function fetchMovementWithPolling(
  deps: DirectActorTurnDeps,
  ref: MovementRef,
): Promise<ActorMovementSummary> {
  if (ref.refId === null) {
    return {
      movementId: ref.id,
      state: "none",
      reason: ref.reason ?? (ref.state === "pending" ? "pending_without_ref" : "not_an_exam_request"),
    };
  }
  const intervalMs = deps.movementPollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const timeoutMs = deps.movementPollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const startedAt = now();
  const late: ActorMovementSummary = { movementId: ref.id, state: "none", reason: "late" };
  for (;;) {
    let fetched: unknown;
    try {
      // The API holds this request open for up to 3 s, so the time left limits it too.
      const answer = await Promise.race([
        deps.client.getActorMovement(deps.stationRunId, ref.refId).then((value: unknown) => ({ value })),
        sleep(Math.max(0, timeoutMs - (now() - startedAt))).then(() => null),
      ]);
      if (answer === null) return late;
      fetched = answer.value;
    } catch {
      return { movementId: ref.id, state: "invalid", reason: "movement_fetch_failed" };
    }
    const validated = validateActorMovementResponse(fetched);
    const { summary } = validated;
    if (summary.state !== "pending") {
      if (validated.clip !== undefined && deps.onMovementClip !== undefined) {
        let handover: { playback: "playing" | "refused"; reason?: string };
        try {
          handover = deps.onMovementClip({ actorId: deps.actorId, movementId: summary.movementId, clip: validated.clip });
        } catch {
          handover = { playback: "refused", reason: "player_error" };
        }
        return {
          ...summary,
          actorId: deps.actorId,
          playback: handover.playback,
          ...(handover.reason !== undefined ? { reason: handover.reason } : {}),
        };
      }
      return summary;
    }
    const elapsed = now() - startedAt;
    if (elapsed >= timeoutMs) {
      return late;
    }
    await sleep(Math.min(intervalMs, timeoutMs - elapsed));
  }
}

export async function sendDirectActorUtterance(deps: DirectActorTurnDeps): Promise<DirectActorTurnResult> {
  const response = await deps.client.requestActorResponse(deps.stationRunId, {
    actorId: deps.actorId,
    learnerUtterance: deps.text,
    atSecond: deps.atSecond,
  });
  const caption = captionFromResponse(response);
  // Fix 1: start asking for the movement now, in parallel with speaking.
  // The fetch runs even if the speak path throws.
  const movementPromise = fetchMovementWithPolling(deps, movementRefFromResponse(response)).catch(
    (): ActorMovementSummary => ({ movementId: null, state: "invalid", reason: "movement_fetch_failed" }),
  );
  const childSafety = isRecord(response) ? response["childSafety"] : undefined;
  const notice = isRecord(childSafety) ? childSafety["message"] : undefined;
  if (typeof notice === "string" && notice !== "") {
    deps.notice(notice);
    return { caption: undefined, movement: movementPromise };
  }
  if (caption !== undefined) await deps.speak({ actorId: deps.actorId, caption, response });
  return { caption, movement: movementPromise };
}
