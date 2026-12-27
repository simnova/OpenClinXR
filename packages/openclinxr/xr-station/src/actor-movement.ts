/**
 * PHY10 client-side receipt check for one exam movement.
 *
 * The API response to GET /sessions/:id/actor-movements/:ref is validated
 * here before anything may use it: same limits the API enforces (1 MB max,
 * bounded bones/frames, finite rotvecs, fps 30) and, for a live clip,
 * `checks.passed === true` from the motion service. A saved fallback clip
 * may predate the checks field; a present-but-failing checks value is
 * never accepted. This card only receives and checks the clip; applying
 * it to the body is a later card.
 */

export type ActorMovementSummary = {
  movementId: string | null;
  state: "live" | "fallback" | "pending" | "none" | "invalid";
  reason?: string;
  frames?: number;
  fps?: number;
  boneCount?: number;
  checksPassed?: boolean;
};

export type ValidatedActorMovementClip = {
  frames: number;
  fps: number;
  tracks: Record<string, number[]>;
  checks: unknown;
};

export type ValidatedActorMovement = {
  summary: ActorMovementSummary;
  clip?: ValidatedActorMovementClip;
};

const MAX_BYTES = 1_000_000;
const MAX_BONES = 64;
const MAX_FRAMES = 240;
const BONE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(movementId: string | null, reason: string): ValidatedActorMovement {
  return { summary: { movementId, state: "invalid", reason } };
}

export function validateActorMovementResponse(raw: unknown): ValidatedActorMovement {
  if (!isRecord(raw)) return invalid(null, "response_not_object");
  let byteLength = 0;
  try {
    byteLength = new TextEncoder().encode(JSON.stringify(raw)).length;
  } catch {
    return invalid(null, "response_not_serializable");
  }
  if (byteLength > MAX_BYTES) return invalid(null, "clip_too_large");

  const movementId = typeof raw["movementId"] === "string" ? raw["movementId"] : null;
  const state = raw["state"];

  if (state === "pending") {
    return { summary: { movementId, state: "pending" } };
  }
  if (state === "none") {
    const reason = typeof raw["reason"] === "string" ? raw["reason"] : "no_movement";
    return { summary: { movementId, state: "none", reason } };
  }
  if (state !== "live" && state !== "fallback") {
    return invalid(movementId, "state_unrecognized");
  }

  const clip = raw["clip"];
  if (!isRecord(clip)) return invalid(movementId, "clip_missing");
  const checks = clip["checks"];
  let checksPassed: boolean | undefined;
  if (checks !== null && checks !== undefined) {
    if (!isRecord(checks) || checks["passed"] !== true) return invalid(movementId, "checks_not_passed");
    checksPassed = true;
  } else if (state === "live") {
    return invalid(movementId, "checks_not_passed");
  }

  const frames = clip["frames"];
  const fps = clip["fps"];
  if (typeof frames !== "number" || !Number.isInteger(frames) || frames < 2 || frames > MAX_FRAMES) {
    return invalid(movementId, "frames_out_of_limits");
  }
  if (fps !== 30) return invalid(movementId, "fps_not_30");
  const tracks = clip["tracks"];
  if (!isRecord(tracks)) return invalid(movementId, "tracks_missing");
  const boneNames = Object.keys(tracks);
  if (boneNames.length === 0 || boneNames.length > MAX_BONES) return invalid(movementId, "bones_out_of_limits");
  for (const bone of boneNames) {
    if (!BONE_NAME.test(bone)) return invalid(movementId, "bone_name_invalid");
    const values = tracks[bone];
    if (!Array.isArray(values) || values.length !== frames * 3) return invalid(movementId, "track_length_mismatch");
    if (!values.every((value) => typeof value === "number" && Number.isFinite(value))) {
      return invalid(movementId, "track_value_non_finite");
    }
  }

  return {
    summary: {
      movementId,
      state,
      frames,
      fps,
      boneCount: boneNames.length,
      ...(checksPassed !== undefined ? { checksPassed } : {}),
    },
    clip: { frames, fps, tracks: tracks as Record<string, number[]>, checks: checks ?? null },
  };
}

/** One-line status for the learner surface (proof-visible, no track data). */
export function formatActorMovementStatus(summary: ActorMovementSummary): string {
  const id = summary.movementId ?? "none";
  if (summary.state === "live" || summary.state === "fallback") {
    const checks = summary.checksPassed === true ? " checks passed" : " checks absent in saved clip";
    return `Movement ${id}: ${summary.state}, ${summary.frames ?? "?"} frames, ${summary.boneCount ?? "?"} bones,${checks}`;
  }
  if (summary.state === "pending") return `Movement ${id}: pending`;
  if (summary.state === "invalid") return `Movement ${id}: invalid (${summary.reason ?? "unknown"})`;
  return `Movement ${id}: none${summary.reason !== undefined ? ` (${summary.reason})` : ""}`;
}
