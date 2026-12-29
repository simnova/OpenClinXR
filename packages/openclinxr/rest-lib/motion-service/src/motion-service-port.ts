/**
 * PHY10: the API-side port to the local motion service.
 *
 * Configuration: `OPENCLINXR_MOTION_SERVICE_URL` (loopback only; absent
 * means off). The request deadline sent to the service is 2.0 s and the
 * hard client time limit is 2.5 s, so the spoken reply path never waits on
 * movement generation (the route starts this resolution without awaiting
 * it; see encounter-session-routes.ts).
 *
 * Order of answers, per brief: a live clip that passed its checks, else a
 * saved fallback clip for that person, else no movement with a recorded
 * reason. Every candidate clip is shape/size validated here before it can
 * reach a learner (1 MB max, bounded bones/frames, finite rotvecs).
 *
 * Resting pose port: `RestingPosePort.restingPoseForPerson` is the one seam
 * the recipe step (PHY9) and this card share. The default implementation
 * reads, in order: `OPENCLINXR_RESTING_POSE_FILE`, then
 * `OPENCLINXR_RESTING_POSE_DIR/<actorId>.json` (or
 * `<scenarioId>__<actorId>.json`), then the pose file of the approved built
 * bundle, the same file the play routes serve. A pose is the
 * pose-settle JSON (`openclinxr.settled-pose.v1`); its `posture` field wins
 * over the case placement when both exist.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { Scenario } from "@openclinxr/shared-schemas";
import { pinFromDecisions, type Resolution, type ResolvedActor, type ServedLayout, resolveBundleForScenario, runsDirOf } from "@openclinxr/case-approval";
import type { ExamMovementId, ExamRequestPosture } from "@rest-lib/exam-request-detection";
import { isRecord, monitorDirectionInPersonFrame, validateMotionClip, type ValidatedMotionClip } from "@rest-lib/motion-clip";

export type MotionPosture = ExamRequestPosture;

/** 8 passed the same checks as 15 on 40 arm movements (5 people and postures) and took a third less time. */
const MOTION_STEPS = 8;
export const MOTION_SERVICE_DEADLINE_MS = 2_000;
export const MOTION_SERVICE_TIMEOUT_MS = 2_500;

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1"]);

export function isLoopbackMotionServiceUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    const hostname = url.hostname.replace(/^\[|\]$/gu, "");
    return (url.protocol === "http:" || url.protocol === "https:") && LOOPBACK_HOSTNAMES.has(hostname);
  } catch {
    return false;
  }
}

/** Env reader: absent/blank means off (null); a non-loopback value stays visible so the route can record why. */
export function motionServiceUrlFromEnv(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env["OPENCLINXR_MOTION_SERVICE_URL"]?.trim();
  return raw === undefined || raw === "" ? null : raw;
}

/** One person's resting pose (pose-settle JSON) plus its posture when known. */
export interface RestingPoseForPerson {
  pose: Record<string, unknown>;
  posture?: MotionPosture;
  source: string;
}

export interface RestingPosePort {
  restingPoseForPerson(input: { scenario: Scenario; actorId: string }): Promise<RestingPoseForPerson | null>;
}

export type ReadTextFile = (path: string) => Promise<string | null>;

const defaultReadText: ReadTextFile = async (path) =>
  readFile(path, "utf8").catch(() => null);

function normalizePosture(value: unknown): MotionPosture | undefined {
  if (value === "seated" || value === "lying" || value === "standing") return value;
  if (value === "supine") return "lying";
  return undefined;
}

type BuiltActorResolver = (input: { scenario: Scenario; actorId: string }) => Promise<ResolvedActor | null>;

/** Resolves the approved bundle once: a movement needs both the person and the pose from it. */
export function createBuiltActorResolver(deps: { persistence: { listScenarioReviewDecisions?: () => Promise<unknown> | unknown }; runsDir?: string }): BuiltActorResolver {
  let resolution: Promise<Resolution> | undefined;
  const resolve = async (scenario: Scenario): Promise<Resolution> => {
    const decisions = (await Promise.resolve(deps.persistence.listScenarioReviewDecisions?.() ?? [])) as Parameters<
      typeof pinFromDecisions
    >[0];
    return resolveBundleForScenario({
      scenario,
      pin: pinFromDecisions(decisions, scenario),
      runsDir: runsDirOf(deps.runsDir === undefined ? {} : { runsDir: deps.runsDir }),
    });
  };
  return async ({ scenario, actorId }) => {
    resolution ??= resolve(scenario);
    const resolved = await resolution;
    return resolved.kind === "built" ? (resolved.actors.find((actor) => actor.actorId === actorId) ?? null) : null;
  };
}

export function createRestingPosePort(deps: {
  readText?: ReadTextFile;
  env?: Record<string, string | undefined>;
  builtActor?: BuiltActorResolver;
} = {}): RestingPosePort {
  const readText = deps.readText ?? defaultReadText;
  const env = deps.env ?? process.env;
  return {
    async restingPoseForPerson({ scenario, actorId }) {
      const candidates: Array<{ path: string; source: string }> = [];
      const fileOverride = env["OPENCLINXR_RESTING_POSE_FILE"]?.trim();
      if (fileOverride) candidates.push({ path: fileOverride, source: "env:OPENCLINXR_RESTING_POSE_FILE" });
      const dirOverride = env["OPENCLINXR_RESTING_POSE_DIR"]?.trim();
      if (dirOverride) {
        candidates.push({ path: join(dirOverride, `${actorId}.json`), source: "env:OPENCLINXR_RESTING_POSE_DIR" });
        candidates.push({
          path: join(dirOverride, `${scenario.scenarioId}__${actorId}.json`),
          source: "env:OPENCLINXR_RESTING_POSE_DIR",
        });
      }
      const bundlePose = (await deps.builtActor?.({ scenario, actorId }))?.restingPose;
      if (bundlePose) candidates.push({ path: bundlePose.abs, source: "bundle:resting-pose" });
      for (const candidate of candidates) {
        const text = await readText(candidate.path);
        if (text === null) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(text) as unknown;
        } catch {
          continue;
        }
        if (!isRecord(parsed) || !isRecord(parsed["bones"])) continue;
        const posture = normalizePosture(parsed["posture"]);
        return {
          pose: parsed,
          ...(posture !== undefined ? { posture } : {}),
          source: candidate.source,
        };
      }
      return null;
    },
  };
}

/** The person's GLB path on this machine (the motion service reads it directly, loopback-local). */
export type PersonGlbResolver = (input: { scenario: Scenario; actorId: string }) => Promise<string | null>;

/**
 * Default GLB resolution: `OPENCLINXR_MOTION_ACTOR_GLB` trial override
 * first, else the approved built bundle's actor GLB (same resolution the
 * play routes use). Returns null when the case has no built person.
 */
export function createBundlePersonGlbResolver(deps: {
  builtActor: BuiltActorResolver;
  env?: Record<string, string | undefined>;
}): PersonGlbResolver {
  const env = deps.env ?? process.env;
  return async (input) => env["OPENCLINXR_MOTION_ACTOR_GLB"]?.trim() || ((await deps.builtActor(input))?.glb?.abs ?? null);
}

/** PHY11: the monitor-direction resolver input: scenario + actor (+ posture hint). */
export type MonitorTargetForPerson = (input: {
  scenario: Scenario;
  actorId: string;
  posture: MotionPosture;
}) => Promise<readonly [number, number, number] | null>;

/**
 * Default monitor target: the approved built bundle's served layout (the same
 * resolution the play routes use). Null when the bundle is not built/approved,
 * carries no layout, or has no bedside monitor — the movement is then not offered.
 */
export function createBundleMonitorTargetResolver(deps: {
  persistence: { listScenarioReviewDecisions?: () => Promise<unknown> | unknown };
  runsDir?: string;
}): MonitorTargetForPerson {
  let resolution: Promise<Resolution> | undefined;
  const resolve = async (scenario: Scenario): Promise<Resolution> => {
    const decisions = (await Promise.resolve(deps.persistence.listScenarioReviewDecisions?.() ?? [])) as Parameters<
      typeof pinFromDecisions
    >[0];
    return resolveBundleForScenario({
      scenario,
      pin: pinFromDecisions(decisions, scenario),
      runsDir: runsDirOf(deps.runsDir === undefined ? {} : { runsDir: deps.runsDir }),
    });
  };
  return async ({ scenario, actorId }) => {
    resolution ??= resolve(scenario);
    const resolved = await resolution;
    if (resolved.kind !== "built" || resolved.layout === undefined) return null;
    return monitorDirectionInPersonFrame(resolved.layout, actorId);
  };
}

export interface MotionGenerateRequest {
  movement: ExamMovementId;
  person: string;
  posture: MotionPosture;
  glbPath: string;
  restingPose: Record<string, unknown>;
  /** PHY12 fix 9: per-request seed (session + actor + count); absent keeps the trial default. */
  seed?: number;
  /** PHY11: point-at-monitor only — unit-free direction in the person's GLB frame. */
  targetDirection?: readonly [number, number, number];
}

export interface MotionServicePort {
  generate(request: MotionGenerateRequest): Promise<unknown>;
}

/**
 * HTTP port to tools/openclinxr/motion-service (POST /generate, loopback
 * only). The deadline is the service-side limit; the abort is the hard
 * 2.5 s client limit. `fallback: true` lets the service answer with its
 * own saved clip when the live job is late or fails its checks.
 */
export function createHttpMotionServicePort(deps: {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  deadlineMs?: number;
}): MotionServicePort {
  if (!isLoopbackMotionServiceUrl(deps.baseUrl)) {
    throw new Error(`motion service url must be loopback: ${deps.baseUrl}`);
  }
  const baseUrl = deps.baseUrl.replace(/\/$/u, "");
  const timeoutMs = deps.timeoutMs ?? MOTION_SERVICE_TIMEOUT_MS;
  const deadlineMs = deps.deadlineMs ?? MOTION_SERVICE_DEADLINE_MS;
  return {
    async generate(request) {
      const doFetch = deps.fetchImpl ?? fetch;
      const response = await doFetch(`${baseUrl}/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          movement: request.movement,
          person: request.person,
          posture: request.posture,
          rig: { glb: request.glbPath },
          resting_pose: request.restingPose,
          duration: 3.0,
          seed: request.seed ?? 42,
          ...(request.targetDirection !== undefined ? { target_direction: [...request.targetDirection] } : {}),
          steps: MOTION_STEPS,
          deadline_ms: deadlineMs,
          fallback: true,
          correct: true,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      return (await response.json()) as unknown;
    },
  };
}

export type ResolvedActorMovement =
  | { state: "live" | "fallback"; clip: ValidatedMotionClip }
  | { state: "none"; reason: string };

const SAVED_AIM_LIMIT_DEG = 5;

/** True when the saved pointing clip was made for (nearly) the direction the monitor is in now. */
function savedAimMatches(raw: unknown, wanted: readonly [number, number, number]): boolean {
  const saved = isRecord(raw) ? raw["target_direction"] : undefined;
  if (!Array.isArray(saved) || saved.length !== 3 || !saved.every((v) => typeof v === "number" && Number.isFinite(v))) return false;
  const [x, y, z] = saved as [number, number, number];
  const lengths = Math.hypot(x, y, z) * Math.hypot(...wanted);
  if (!(lengths > 0)) return false;
  return (x * wanted[0] + y * wanted[1] + z * wanted[2]) / lengths >= Math.cos((SAVED_AIM_LIMIT_DEG * Math.PI) / 180);
}

async function loadSavedFallbackClip(deps: {
  fallbackDir: string | null | undefined;
  readText: ReadTextFile;
  person: string;
  posture: MotionPosture;
  movementId: ExamMovementId;
  /** Pointing only: where the monitor is now. A clip aimed elsewhere is not served. */
  targetDirection?: readonly [number, number, number] | undefined;
}): Promise<ValidatedMotionClip | null> {
  if (!deps.fallbackDir) return null;
  const candidates = [
    join(deps.fallbackDir, `${deps.person}__${deps.posture}__${deps.movementId}.json`),
    join(deps.fallbackDir, `${deps.movementId}.json`),
  ];
  for (const path of candidates) {
    const text = await deps.readText(path);
    if (text === null) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      continue;
    }
    if (deps.targetDirection !== undefined && !savedAimMatches(parsed, deps.targetDirection)) continue;
    const validation = validateMotionClip(parsed, deps.movementId);
    if (validation.ok) return { ...validation.clip, state: "fallback" };
  }
  return null;
}

/**
 * Resolve one detected exam request to a checked live clip, a saved
 * fallback clip, or a recorded no-movement reason. Never throws.
 */
export async function resolveActorMovement(deps: {
  movementId: ExamMovementId;
  person: string;
  scenario: Scenario;
  postureHint?: MotionPosture | null;
  posePort: RestingPosePort;
  glbForPerson: PersonGlbResolver;
  motionPort: MotionServicePort | null;
  fallbackDir?: string | null;
  readText?: ReadTextFile;
  /** PHY12 fix 9: forwarded to the motion service so one request does not look identical every time. */
  seed?: number;
  /** PHY11: point-at-monitor target direction in the person's GLB frame; absent keeps the recorded refusal. */
  monitorTargetForPerson?: MonitorTargetForPerson;
}): Promise<ResolvedActorMovement> {
  const readText = deps.readText ?? defaultReadText;
  const fallbackDir = deps.fallbackDir ?? null;
  let targetDirection: readonly [number, number, number] | undefined;
  const tryFallback = async (fallbackPosture: MotionPosture): Promise<ResolvedActorMovement | null> => {
    const clip = await loadSavedFallbackClip({
      fallbackDir,
      readText,
      person: deps.person,
      posture: fallbackPosture,
      movementId: deps.movementId,
      targetDirection,
    });
    return clip === null ? null : { state: "fallback", clip };
  };

  const resting = await deps.posePort.restingPoseForPerson({
    scenario: deps.scenario,
    actorId: deps.person,
  });
  const posture: MotionPosture = resting?.posture ?? deps.postureHint ?? "seated";

  // PHY12 fix 5: a person who lies by the saved pose gets no lean-forward,
  // not even a saved clip (the pose path bypassed the case-placement gate).
  if (deps.movementId === "lean-forward" && posture === "lying") {
    return { state: "none", reason: "posture_not_offered" };
  }
  // PHY11: point-at-monitor aims at the built bundle's real monitor. The
  // target resolver gives the direction in the service FK (support) frame;
  // without a monitor (or without a resolver) the movement is not offered live.
  if (deps.movementId === "point-at-monitor") {
    try {
      targetDirection =
        (await deps.monitorTargetForPerson?.({ scenario: deps.scenario, actorId: deps.person, posture })) ?? undefined;
    } catch {
      targetDirection = undefined;
    }
    if (targetDirection === undefined) {
      // PHY11b review fix: when a resolver exists and says there is no
      // monitor in this bundle, the movement is not offered at all -- a
      // saved clip from another bundle would point at a monitor that is
      // not here. Without a resolver (legacy wiring) a saved clip may
      // still answer, as before.
      if (deps.monitorTargetForPerson !== undefined) {
        return { state: "none", reason: "monitor_unavailable" };
      }
      return (await tryFallback(posture)) ?? { state: "none", reason: "target_point_unavailable" };
    }
  }
  if (resting === null) {
    return (await tryFallback(posture)) ?? { state: "none", reason: "resting_pose_unavailable" };
  }
  const glbPath = await deps.glbForPerson({ scenario: deps.scenario, actorId: deps.person });
  if (glbPath === null) {
    return (await tryFallback(posture)) ?? { state: "none", reason: "person_glb_unavailable" };
  }
  if (deps.motionPort === null) {
    return (await tryFallback(posture)) ?? { state: "none", reason: "motion_service_off" };
  }

  let liveReason = "motion_service_error";
  try {
    const raw = await deps.motionPort.generate({
      movement: deps.movementId,
      person: deps.person,
      posture,
      glbPath,
      restingPose: resting.pose,
      ...(deps.seed !== undefined ? { seed: deps.seed } : {}),
      ...(targetDirection !== undefined ? { targetDirection } : {}),
    });
    const validation = validateMotionClip(raw, deps.movementId);
    if (validation.ok) return { state: validation.clip.state, clip: validation.clip };
    liveReason = validation.reason;
    // PHY11b: a plain refusal (monitor behind the person's head) is final:
    // no saved clip aims anywhere sensible for this geometry either.
    if (isRecord(raw) && typeof raw["plainReason"] === "string" && raw["plainReason"].length > 0) {
      return { state: "none", reason: validation.reason };
    }
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    liveReason = name === "TimeoutError" || name === "AbortError" ? "motion_service_timeout" : "motion_service_unavailable";
  }
  return (await tryFallback(posture)) ?? { state: "none", reason: liveReason };
}
