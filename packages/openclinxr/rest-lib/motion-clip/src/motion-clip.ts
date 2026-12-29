/**
 * Motion clip validation and monitor direction for the motion service port:
 * the shape/size gate for one service answer, and the person-frame direction
 * to the built bundle's bedside monitor. Split from motion-service-port.ts.
 */
import type { ServedLayout } from "@openclinxr/case-approval";
import type { ExamMovementId } from "@rest-lib/exam-request-detection";

export const MOTION_CLIP_MAX_BYTES = 1_000_000;
export const MOTION_CLIP_MAX_BONES = 64;
export const MOTION_CLIP_MAX_FRAMES = 240;
/** PHY14: a clip may carry one bounded translation track (deep-breath):
 * local bone offsets in metres, per-frame vector norm at most this. */
export const MOTION_CLIP_MAX_TRANSLATION_M = 0.05;

/** Screen centre height of the bedside monitor, measured in the running room (1.104 m). */
const MONITOR_SCREEN_Y_M = 1.1;

/**
 * PHY11/PHY11b: direction from a person to the built bundle's monitor,
 * expressed in the frame the motion service's FK works in.
 *
 * That frame is the SUPPORT GLB frame, not the upright person GLB frame:
 * the saved resting pose's root sits in support coordinates (bed head
 * toward support +X, stretcher head toward support −Z), the service FK
 * world is those coordinates, and the runtime places the support by its
 * headingRadians yaw (three.js Ry(θ): local +X maps to (cosθ, −sinθ) and
 * local +Z to (sinθ, cosθ) in runtime XZ). So the service-frame direction
 * is the inverse support yaw applied to the runtime actor→monitor vector.
 * The old supine branch instead decomposed runtime→anatomical axes and
 * then assumed side = −Z_glb / torso = −X_glb for every support, which is
 * only the exam-table frame: for the bed in the PHY11 proof it returned
 * the exact opposite horizontal direction and the patient pointed at the
 * headboard while the service aim check (same wrong vector) passed.
 *
 * Seated: the chair support's heading equals the actor heading (both are
 * the chair front direction), so this reduces to the old side/facing
 * decomposition. Standing has no support: the actor heading is the yaw.
 * The vertical component is monitor screen height minus shoulder height
 * (seated 1.15 m, standing 1.45 m, supine support deck + 0.12 m); a yaw
 * leaves the world-up component unchanged.
 * Returns null when the layout has no such actor or no bedside monitor.
 */
export function monitorDirectionInPersonFrame(
  layout: ServedLayout,
  actorId: string,
): readonly [number, number, number] | null {
  const actor = layout.actors.find((candidate) => candidate.actorId === actorId);
  const monitor = layout.equipment.find(
    (candidate) => candidate.equipmentId === "bedside_monitor_equipment" || candidate.planEquipmentId === "bedside-monitor",
  );
  if (actor === undefined || monitor === undefined) return null;
  const dx = monitor.position.x - actor.position.x;
  const dz = monitor.position.z - actor.position.z;
  const support = layout.supports.find((candidate) => candidate.actorId === actorId);
  const theta = support?.headingRadians ?? actor.headingRadians;
  const sin = Math.sin(theta);
  const cos = Math.cos(theta);
  const svcX = cos * dx - sin * dz;
  const svcZ = sin * dx + cos * dz;
  if (actor.posture === "supine") {
    const deck = support?.deckTopYMeters ?? 0.78;
    return [svcX, MONITOR_SCREEN_Y_M - (deck + 0.12), svcZ];
  }
  const shoulderY = actor.posture === "seated" ? 1.15 : 1.45;
  return [svcX, MONITOR_SCREEN_Y_M - shoulderY, svcZ];
}

export interface ValidatedMotionClip {
  movementId: ExamMovementId;
  state: "live" | "fallback";
  frames: number;
  fps: number;
  duration?: number;
  tracks: Record<string, number[]>;
  /** PHY14 bounded translation track (deep-breath only); absent otherwise. */
  translations?: Record<string, number[]>;
  checks: unknown;
  elapsedMs?: number;
}

export type MotionClipValidation =
  | { ok: true; clip: ValidatedMotionClip }
  | { ok: false; reason: string };

const BONE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/**
 * Shape/size gate for one service answer. Live answers must carry
 * `checks.passed === true`; saved fallback clips were passed clips when
 * saved and may predate the checks field, so an absent/null checks value
 * is accepted for fallback only (a present failing checks value never is).
 */
export function validateMotionClip(raw: unknown, expectedMovementId: ExamMovementId): MotionClipValidation {
  if (!isRecord(raw)) return { ok: false, reason: "clip_not_object" };
  if (JSON.stringify(raw).length > MOTION_CLIP_MAX_BYTES) return { ok: false, reason: "clip_too_large" };
  if (raw["ok"] !== true) {
    // PHY11b: a plain refusal (e.g. the monitor is behind the person's
    // head) carries a sentence, not a code; keep it verbatim so the
    // recorded reason reads plainly and no fallback is served for it.
    if (typeof raw["plainReason"] === "string" && raw["plainReason"].length > 0) {
      return { ok: false, reason: raw["plainReason"] };
    }
    const status = typeof raw["status"] === "string" ? raw["status"] : "unknown";
    const reason = typeof raw["reason"] === "string" ? raw["reason"] : status;
    return { ok: false, reason: `service_${reason}` };
  }
  if (raw["movement"] !== expectedMovementId) return { ok: false, reason: "movement_mismatch" };
  const state: ValidatedMotionClip["state"] = raw["source"] === "fallback" ? "fallback" : "live";
  const checks = raw["checks"];
  if (state === "live") {
    if (!isRecord(checks) || checks["passed"] !== true) return { ok: false, reason: "checks_not_passed" };
  } else if (checks !== null && checks !== undefined) {
    if (!isRecord(checks) || checks["passed"] !== true) return { ok: false, reason: "checks_not_passed" };
    // PHY11b: a saved clip whose movement goal failed is never served.
    // (Files saved before goals existed have no goalPassed and keep the
    // legacy behaviour above.)
    if (checks["goalPassed"] === false) return { ok: false, reason: "goal_not_passed" };
  }
  const frames = raw["frames"];
  const fps = raw["fps"];
  if (typeof frames !== "number" || !Number.isInteger(frames) || frames < 2 || frames > MOTION_CLIP_MAX_FRAMES) {
    return { ok: false, reason: "frames_out_of_limits" };
  }
  if (fps !== 30) return { ok: false, reason: "fps_not_30" };
  const tracks = raw["tracks"];
  if (!isRecord(tracks)) return { ok: false, reason: "tracks_missing" };
  const boneNames = Object.keys(tracks);
  if (boneNames.length === 0 || boneNames.length > MOTION_CLIP_MAX_BONES) {
    return { ok: false, reason: "bones_out_of_limits" };
  }
  for (const bone of boneNames) {
    if (!BONE_NAME.test(bone)) return { ok: false, reason: "bone_name_invalid" };
    const values = tracks[bone];
    if (!Array.isArray(values) || values.length !== frames * 3) {
      return { ok: false, reason: "track_length_mismatch" };
    }
    if (!values.every((value) => typeof value === "number" && Number.isFinite(value))) {
      return { ok: false, reason: "track_value_non_finite" };
    }
  }
  // PHY14: optional bounded translation track, same shape discipline.
  let translations: Record<string, number[]> | undefined;
  const rawTranslations = raw["translations"];
  if (rawTranslations !== undefined && rawTranslations !== null) {
    if (!isRecord(rawTranslations)) return { ok: false, reason: "translations_invalid" };
    const translationBones = Object.keys(rawTranslations);
    if (translationBones.length > MOTION_CLIP_MAX_BONES) return { ok: false, reason: "translations_out_of_limits" };
    for (const bone of translationBones) {
      if (!BONE_NAME.test(bone)) return { ok: false, reason: "bone_name_invalid" };
      const values = rawTranslations[bone];
      if (!Array.isArray(values) || values.length !== frames * 3) {
        return { ok: false, reason: "translation_length_mismatch" };
      }
      if (!values.every((value) => typeof value === "number" && Number.isFinite(value))) {
        return { ok: false, reason: "track_value_non_finite" };
      }
      for (let f = 0; f < frames; f += 1) {
        const norm = Math.hypot(values[f * 3] as number, values[f * 3 + 1] as number, values[f * 3 + 2] as number);
        if (norm > MOTION_CLIP_MAX_TRANSLATION_M + 1e-9) return { ok: false, reason: "translation_out_of_bounds" };
      }
    }
    translations = rawTranslations as Record<string, number[]>;
  }
  return {
    ok: true,
    clip: {
      movementId: expectedMovementId,
      state,
      frames,
      fps,
      ...(typeof raw["duration"] === "number" ? { duration: raw["duration"] } : {}),
      tracks: tracks as Record<string, number[]>,
      ...(translations !== undefined ? { translations } : {}),
      checks: checks ?? null,
      ...(typeof raw["elapsedMs"] === "number" ? { elapsedMs: raw["elapsedMs"] } : {}),
    },
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One person of the approved built bundle, or null when the case has none. */
