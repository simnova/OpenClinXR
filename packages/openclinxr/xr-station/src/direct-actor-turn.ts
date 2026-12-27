/**
 * PHY10: one direct (non-sync) learner utterance turn.
 *
 * Sends the sentence to POST /sessions/:id/actor-response for the addressed
 * actor, plays the reply through the caller's existing speak path FIRST,
 * and only then fetches the exam movement (when the response carries a
 * ref) from the API's actor-movements route and checks it with
 * validateActorMovementResponse. Applying the clip to the body is a later
 * card; this function receives and checks it and returns a summary.
 */

import type { StationApiClient } from "./api-client.js";
import {
  type ActorMovementSummary,
  formatActorMovementStatus,
  validateActorMovementResponse,
} from "./actor-movement.js";

export interface DirectActorTurnDeps {
  client: Pick<StationApiClient, "requestActorResponse" | "getActorMovement">;
  stationRunId: string;
  actorId: string;
  text: string;
  atSecond: number;
  /** Existing reply path (caption + speech). Awaited before any movement fetch. */
  speak(input: { actorId: string; caption: string; response: unknown }): Promise<void> | void;
}

export interface DirectActorTurnResult {
  caption: string | undefined;
  movement: ActorMovementSummary;
  movementStatusLine: string;
}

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

export async function sendDirectActorUtterance(deps: DirectActorTurnDeps): Promise<DirectActorTurnResult> {
  const response = await deps.client.requestActorResponse(deps.stationRunId, {
    actorId: deps.actorId,
    learnerUtterance: deps.text,
    atSecond: deps.atSecond,
  });
  const caption = captionFromResponse(response);
  if (caption !== undefined) {
    await deps.speak({ actorId: deps.actorId, caption, response });
  }

  const ref = movementRefFromResponse(response);
  let movement: ActorMovementSummary;
  if (ref.refId === null) {
    movement = {
      movementId: ref.id,
      state: "none",
      reason: ref.reason ?? (ref.state === "pending" ? "pending_without_ref" : "not_an_exam_request"),
    };
  } else {
    let fetched: unknown;
    try {
      fetched = await deps.client.getActorMovement(deps.stationRunId, ref.refId);
    } catch {
      fetched = null;
    }
    movement =
      fetched === null
        ? { movementId: ref.id, state: "invalid", reason: "movement_fetch_failed" }
        : validateActorMovementResponse(fetched).summary;
  }
  return { caption, movement, movementStatusLine: formatActorMovementStatus(movement) };
}
