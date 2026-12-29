/**
 * THE CANONICAL COMPILE ENTRY — one function turns a MotionProgram and a SkeletonProfile into one
 * CompiledMotionClipV1.
 *
 * Card tsk_fd3856d1d8e23ec1 (the keystone). Every action in the program reaches a primitive — the
 * injected map when one is supplied, `resolvePrimitive` from the real registry otherwise — and every
 * fragment returns through one clip representation. Unknown primitive ids are REFUSED (never
 * silently skipped); a fragment attributed to a different action than the one that asked for it is
 * REFUSED (the clip's actionIds would otherwise stop meaning anything).
 *
 * CONTRACT THE PRIMITIVE SEAM IS PROVEN AGAINST: the request carries the FULL action and the FULL
 * skeletonProfile (no projection) plus a derived string seed, and the clip's `compileIdentity`
 * block records that seed — the same string each primitive received. Neither input is mutated.
 *
 * CLIP IDENTITY (issue #0): a program carries the case's request in provenance refs of the form
 * `touch:<ComplianceRegion>` — the authored touch site a reviewer traces back to. When refs name
 * exactly ONE declared compliance site, the clip realises one requested response clip and its
 * `clipId` IS that clip's name, derived by scenario-fixtures' `responseClipForBodyRegion` —
 * imported, never re-derived, so the bank row, the resolver and the compiler output share one
 * naming source. Any other program (no touch ref, a non-compliance token, or several distinct
 * sites in one compile) has no single requested identity and keeps the deterministic content id,
 * so a constant clipId and a bake-time rename adapter are both structurally unable to satisfy the
 * seam. The content digest identity remains available on the clip as `source.motionProgramHash`
 * and `targetRig.skeletonProfileHash`.
 *
 * ADMISSION + SELF-CHECK (RI17): a program whose provenance declares `llm_proposal` (it came
 * from outside the deterministic planner) is refused here by
 * `validateLLMScenarioMotionProgram`, with case facts derived from the program itself
 * (its scenarioId, its single actorId, and the declared `touch:<region>` provenance refs).
 * Deterministic programs are not routed through the LLM gate — their producer already
 * validated them — so the keystone fixture's deterministic provenance still forwards.
 * Every compiled clip then carries `checks`: the track-contract violations, the
 * joint-limit evidence, and the seven motion-evidence gates measured off the compiled
 * tracks. The bake refuses a clip carrying track or joint-limit violations.
 */

import { createHash } from "node:crypto";
import { responseClipForBodyRegion } from "@openclinxr/scenario-fixtures/scenario-bank";
import { COMPLIANCE_TO_MOTION_REGION } from "@motion-compiler-lib/program";
import { MOTION_PLAN_CLAIM_BOUNDARY, type MotionProgram } from "@motion-compiler-lib/program";
import {
  CLIP_SCHEMA_VERSION,
  type CompiledMotionFragment,
  type CompiledMotionTrack,
  type PrimitiveRequest,
} from "@motion-compiler-lib/trajectory";
import { createPrimitiveRegistry, resolvePrimitive } from "@motion-compiler-lib/primitives";
import {
  canonicalMotionProgramHash,
  deterministicCompileIdentity,
  validateLLMScenarioMotionProgram,
} from "@motion-compiler-lib/program";
import { violationsInTracks } from "@motion-compiler-lib/trajectory";
import {
  CONSERVATIVE_ENGINEERING_LIMITS_RAD,
  evaluateJointLimits,
  validateJointLimitEvidence,
  type JointLimitEvidence,
} from "@motion-compiler-lib/evidence";
import {
  combineMotionVerdict,
  runMotionEvidenceGates,
  type MotionEvidenceReport,
} from "@motion-compiler-lib/evidence";

/** The exact clip shape the keystone freezes — one representation, imported by consumers. */
export type CompiledMotionClipV1 = {
  schemaVersion: typeof CLIP_SCHEMA_VERSION;
  clipId: string;
  source: { scenarioId: string; actorId: string; motionProgramHash: string; actionIds: string[] };
  targetRig: { rigFingerprint: string; skeletonProfileHash: string };
  compileIdentity: {
    compilerVersion: string;
    primitiveLibraryVersion: string;
    variationIndex: number;
    deterministicSeed: string;
  };
  durationSeconds: number;
  tracks: CompiledMotionTrack[];
  /** Compile-time self-check outcome (RI17): every check ran on this clip's tracks. */
  checks: CompiledMotionChecks;
  claimBoundary: string;
  notEvidenceFor: readonly string[];
};

/** One over-limit joint measurement, with the time it was measured at. */
export type JointLimitViolation = {
  joint: string;
  timeSeconds: number;
  measuredRad: number;
  limitRad: number;
};

/** The compile entry's self-check outcome, recorded on every compiled clip. */
export type CompiledMotionChecks = {
  trackViolations: string[];
  jointLimits: JointLimitEvidence;
  jointLimitViolations: JointLimitViolation[];
  evidence: MotionEvidenceReport;
};

export type CompileMotionProgramInput = {
  program: unknown;
  skeletonProfile: unknown;
  /** Compile FUNCTIONS keyed by primitiveId. When omitted, `resolvePrimitive` is used. */
  primitives?: Record<string, (r: PrimitiveRequest) => CompiledMotionFragment>;
};

const CLIP_NOT_EVIDENCE_FOR = [
  "clinical_validity",
  "scoring_validity",
  "production_asset_readiness",
  "quest_readiness",
] as const;

/** Recursive key-sorted serialisation: the same object hashes identically whatever its key order. */
function canonicalJson(value: unknown): string {
  if (value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function sha256Hex(material: string): string {
  return createHash("sha256").update(material).digest("hex");
}

/**
 * The declared clinical touch sites, read from the compliance->motion table — the one place this
 * package declares the touch vocabulary. A provenance ref that names a region outside it is not a
 * case-requested touch, whatever prefix it carries.
 */
const DECLARED_COMPLIANCE_REGIONS: ReadonlySet<string> = new Set(
  COMPLIANCE_TO_MOTION_REGION.map((pair) => pair.compliance),
);

/** Provenance ref prefix for an authored touch: `touch:abdomen_rlq`. */
const TOUCH_REF_PREFIX = "touch:";

/**
 * The response clip a program asks for by provenance, when it asks for exactly one.
 *
 * A program compiled from case data carries the authored touch site in provenance refs of the form
 * `touch:<ComplianceRegion>`. When the refs name exactly one declared compliance site, the clip
 * realises ONE requested response clip and its id IS that clip's name — derived by the
 * scenario-fixtures resolver, which is imported rather than re-derived so the naming rule has a
 * single home. Any other program — no touch ref, a token that is not a compliance region, or
 * several distinct sites in one compile — has no single requested identity and returns undefined.
 */
function requestedClipIdForProgram(program: unknown): string | undefined {
  if (typeof program !== "object" || program === null) return undefined;
  const provenance = (program as { provenance?: unknown }).provenance;
  if (typeof provenance !== "object" || provenance === null) return undefined;
  const refs = (provenance as { sourceRefs?: unknown }).sourceRefs;
  if (!Array.isArray(refs)) return undefined;
  const requested = new Set<string>();
  for (const ref of refs) {
    if (typeof ref !== "string" || !ref.startsWith(TOUCH_REF_PREFIX)) continue;
    const region = ref.slice(TOUCH_REF_PREFIX.length);
    if (DECLARED_COMPLIANCE_REGIONS.has(region)) requested.add(region);
  }
  if (requested.size !== 1) return undefined;
  // Exactly one member; returning from the first (only) iteration needs no assertion.
  for (const region of requested) return responseClipForBodyRegion(region);
  return undefined;
}

/**
 * RI17 admission gate: an `llm_proposal` program (outside the deterministic planner) is
 * refused here, at the one place a program enters the compiler as data. Case facts are
 * derived from the program itself — its scenarioId, its single actorId, and the declared
 * `touch:<region>` provenance refs — because this entry receives no case bundle. A program
 * with no declared touch refs therefore admits no body-region target, which is the
 * case-bounded reading: an LLM proposal that does not name its authored regions is refused.
 */
function refuseLlmProposalOutsideCaseBounds(program: unknown): void {
  if (typeof program !== "object" || program === null) return;
  const record = program as { provenance?: { sourceKind?: unknown; sourceRefs?: unknown }; scenarioId?: unknown; actorId?: unknown };
  if (record.provenance?.sourceKind !== "llm_proposal") return;
  const refs = Array.isArray(record.provenance.sourceRefs) ? record.provenance.sourceRefs : [];
  const authoredComplianceRegions = refs
    .filter((ref): ref is string => typeof ref === "string" && ref.startsWith(TOUCH_REF_PREFIX))
    .map((ref) => ref.slice(TOUCH_REF_PREFIX.length))
    .filter((region) => DECLARED_COMPLIANCE_REGIONS.has(region));
  const verdict = validateLLMScenarioMotionProgram(program, {
    scenarioId: typeof record.scenarioId === "string" ? record.scenarioId : "",
    actorIds: [typeof record.actorId === "string" ? record.actorId : ""],
    authoredComplianceRegions,
  });
  if (!verdict.ok) {
    throw new Error(
      `compileMotionProgram: llm_proposal program refused at the compiler entry — ${verdict.errors.join(" | ")}`,
    );
  }
}

type BindQuat = readonly [number, number, number, number];

function bindQuatFor(skeletonProfile: unknown, boneName: string): BindQuat {
  const joints = (skeletonProfile as { joints?: unknown }).joints;
  if (Array.isArray(joints)) {
    for (const joint of joints) {
      if (typeof joint !== "object" || joint === null) continue;
      const entry = joint as { boneName?: unknown; bindLocalQuaternion?: unknown };
      if (entry.boneName !== boneName) continue;
      const q = entry.bindLocalQuaternion;
      if (Array.isArray(q) && q.length === 4 && q.every((c) => typeof c === "number" && Number.isFinite(c))) {
        return q as unknown as BindQuat;
      }
      if (typeof q === "object" && q !== null) {
        const { x, y, z, w } = q as { x?: unknown; y?: unknown; z?: unknown; w?: unknown };
        if ([x, y, z, w].every((c) => typeof c === "number" && Number.isFinite(c))) {
          return [x as number, y as number, z as number, w as number];
        }
      }
    }
  }
  return [0, 0, 0, 1];
}

/**
 * Engineering limit for a bone, from the conservative defaults: shoulder bones take the
 * shoulder-bend clamp, forearm/elbow bones the elbow-flexion clamp (the same two numbers
 * `ik/solve-chain` clamps at solve time). Any other bone is unchecked — the documented
 * blindness of the joint-limit evidence, recorded in its `cannotSee`.
 */
function engineeringLimitForBone(boneName: string): number | undefined {
  if (/upper_arm|shoulder/i.test(boneName)) return CONSERVATIVE_ENGINEERING_LIMITS_RAD["shoulder_bend"];
  if (/forearm|elbow/i.test(boneName)) return CONSERVATIVE_ENGINEERING_LIMITS_RAD["elbow_flexion"];
  return undefined;
}

/**
 * RI17 self-check: measure the composed tracks against the track contract, the
 * conservative joint limits, and the seven evidence gates. Flexion per bone is the
 * largest angle between a rotation sample and that bone's bind-local quaternion
 * (2·acos(|dot|), the same orientation angle the aa mechanism measures). The evidence
 * fixture carries only what a compiled clip actually knows: no effector keys, contacts,
 * proxy separations or runtime load exist at compile time, so those gates measure their
 * empty inputs and record their blindness; `runtime_smoke` therefore reports fail at
 * compile time by construction (the clip has not been loaded yet) and is re-run by the
 * runtime harnesses after load. Tolerances are the M3 fixture spec this package already
 * ships its gates against — declared here once, at the entry that runs them.
 */
function checkCompiledClip(args: {
  clipId: string;
  tracks: CompiledMotionTrack[];
  skeletonProfile: unknown;
  durationSeconds: number;
}): CompiledMotionChecks {
  const trackViolations = violationsInTracks(args.tracks);
  const limitsByBone: Record<string, number> = {};
  const flexionByBone: Record<string, number> = {};
  const worstTimeByBone = new Map<string, number>();
  for (const track of args.tracks) {
    if (track.property !== "rotationAbsoluteNodeLocal") continue;
    const bind = bindQuatFor(args.skeletonProfile, track.boneName);
    const bindNorm = Math.hypot(bind[0], bind[1], bind[2], bind[3]) || 1;
    track.values.forEach((value, index) => {
      const norm = Math.hypot(value[0], value[1], value[2], value[3]);
      if (!(norm > 0) || !Number.isFinite(norm)) return;
      const dot = Math.abs(
        (value[0] * bind[0] + value[1] * bind[1] + value[2] * bind[2] + value[3] * bind[3]) / (norm * bindNorm),
      );
      const angle = 2 * Math.acos(Math.min(1, dot));
      if (flexionByBone[track.boneName] === undefined || angle > flexionByBone[track.boneName]!) {
        flexionByBone[track.boneName] = angle;
        worstTimeByBone.set(track.boneName, track.times[index] ?? 0);
      }
    });
    const limit = engineeringLimitForBone(track.boneName);
    if (limit !== undefined) limitsByBone[track.boneName] = limit;
  }
  const jointSamples = Object.entries(flexionByBone).map(([id, measuredRad]) => ({ id, measuredRad }));
  const jointLimits = evaluateJointLimits(jointSamples, limitsByBone);
  const jointLimitValidation = validateJointLimitEvidence(jointLimits);
  if (!jointLimitValidation.ok) {
    throw new Error(
      `compileMotionProgram: joint-limit evidence failed its envelope check — ${jointLimitValidation.errors.join(" | ")}`,
    );
  }
  const jointLimitViolations: JointLimitViolation[] = jointLimits.joints
    .filter((joint) => !joint.withinLimit)
    .map((joint) => ({
      joint: joint.id,
      timeSeconds: worstTimeByBone.get(joint.id) ?? 0,
      measuredRad: joint.measuredRad,
      limitRad: joint.limitRad,
    }));
  const frameCount = args.tracks.reduce((max, track) => Math.max(max, track.times.length), 0);
  const rootTrack = args.tracks.find(
    (track) => track.property === "translationAbsoluteNodeLocal" && /^(root|pelvis|hips)$/i.test(track.boneName),
  );
  // No advisory channel has run at compile time: combine with a null advisory verdict
  // so the deterministic report is recorded untouched (its runtime_smoke gate cannot
  // pass until a runtime load is measured downstream).
  const evidence = combineMotionVerdict(runMotionEvidenceGates(
    {
      id: args.clipId,
      fps: args.durationSeconds > 0 && frameCount > 0 ? frameCount / args.durationSeconds : 0,
      frameCount,
      rootTranslationPerFrame: rootTrack
        ? (rootTrack.values as unknown as readonly (readonly [number, number, number])[])
        : [],
      jointFlexionRad: flexionByBone,
      effectorKeys: [],
      contacts: [],
      proxyMinSeparationM: 0,
      trackFrameCounts: args.tracks.map((track) => track.times.length),
      hasNaN: args.tracks.some(
        (track) =>
          track.times.some((time) => !Number.isFinite(time)) ||
          track.values.some((value) => value.some((component) => !Number.isFinite(component))),
      ),
      runtimeLoadedClipName: null,
    },
    {
      effectorTargetErrorToleranceM: 0.02,
      contactErrorToleranceM: 0.01,
      jointLimitsRad: limitsByBone,
      supportDriftToleranceM: 0.05,
      minProxySeparationM: 0,
      expectedRuntimeClipName: args.clipId,
    },
  ), { verdict: null });
  return { trackViolations, jointLimits, jointLimitViolations, evidence };
}

/**
 * Compile every action of `program` against `skeletonProfile` into one deterministic clip.
 *
 * `program` and `skeletonProfile` are treated as immutable — read, never written.
 */
export function compileMotionProgram(input: CompileMotionProgramInput): CompiledMotionClipV1 {
  if (typeof input.program !== "object" || input.program === null) {
    throw new Error("compileMotionProgram: program must be an object");
  }
  refuseLlmProposalOutsideCaseBounds(input.program);
  const program = input.program as { scenarioId?: unknown; actorId?: unknown; actions?: unknown };
  const skeletonProfile = input.skeletonProfile;

  const scenarioId = typeof program.scenarioId === "string" ? program.scenarioId : "";
  const actorId = typeof program.actorId === "string" ? program.actorId : "";
  const actions = Array.isArray(program.actions) ? (program.actions as unknown[]) : [];

  // The program hash is the canonical one the seed contract names; the profile is hashed here
  // because a profile is not required to carry its own digest (rigFingerprint is not a hash).
  const motionProgramHash = canonicalMotionProgramHash(input.program as MotionProgram);
  const skeletonProfileHash = sha256Hex(canonicalJson(skeletonProfile));

  // The identity block IS the canonical five-input derivation; the seed it records is the same
  // string every primitive receives, so the clip's compileIdentity names what each action ran under.
  const compileIdentity = deterministicCompileIdentity({
    program: input.program as MotionProgram,
    skeletonProfileHash,
  });
  const seed = compileIdentity.deterministicSeed;

  const actionIds: string[] = [];
  const fragmentTracks: CompiledMotionTrack[] = [];

  for (const action of actions) {
    const actionId = (action as { actionId?: unknown }).actionId;
    if (typeof actionId !== "string" || actionId.length === 0) {
      throw new Error("compileMotionProgram: an action carries no string actionId — a fragment cannot be attributed");
    }
    const primitiveId = (action as { primitiveId?: unknown }).primitiveId;
    if (typeof primitiveId !== "string" || primitiveId.length === 0) {
      throw new Error(`compileMotionProgram: action "${actionId}" carries no primitiveId`);
    }

    const compileFn =
      input.primitives !== undefined ? resolveInjected(input.primitives, primitiveId) : resolvePrimitive(primitiveId).compile;

    const fragment = compileFn({ action, skeletonProfile, seed });
    if (typeof fragment !== "object" || fragment === null) {
      throw new Error(`compileMotionProgram: primitive "${primitiveId}" returned no fragment for action "${actionId}"`);
    }
    if (fragment.actionId !== actionId) {
      throw new Error(
        `compileMotionProgram: primitive "${primitiveId}" answered for actionId "${fragment.actionId}" but the program's action "${actionId}" asked — a fragment attributed to the wrong action is refused`,
      );
    }
    actionIds.push(actionId);
    fragmentTracks.push(...fragment.tracks);
  }

  // Deterministic ordering, so two identical compiles serialise identically whatever order the
  // fragments returned their tracks in.
  const tracks = [...fragmentTracks].sort((a, b) => {
    const keyA = `${a.boneName}::${a.property}`;
    const keyB = `${b.boneName}::${b.property}`;
    return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
  });

  // Duration is a property of the composed clip, taken from the track times — one source for one
  // number, never a second number that can drift from the tracks it describes.
  const durationSeconds = tracks.reduce((max, track) => {
    const last = track.times[track.times.length - 1] ?? 0;
    return last > max ? last : max;
  }, 0);

  const rigFingerprint = (skeletonProfile as { rigFingerprint?: unknown }).rigFingerprint;

  // The requested identity when the program names one case touch site — the clip the case asks
  // for — and the deterministic content identity otherwise. Agreement with the scenario-fixtures
  // resolver is the seam this entry owns: a bake writes bytes under this id and a runtime finds
  // them by it.
  const clipId =
    requestedClipIdForProgram(program) ?? sha256Hex(`${motionProgramHash}::${skeletonProfileHash}`);
  const checks = checkCompiledClip({ clipId, tracks, skeletonProfile, durationSeconds });

  return {
    schemaVersion: CLIP_SCHEMA_VERSION,
    clipId,
    source: { scenarioId, actorId, motionProgramHash, actionIds },
    targetRig: {
      rigFingerprint: typeof rigFingerprint === "string" ? rigFingerprint : "",
      skeletonProfileHash,
    },
    compileIdentity,
    durationSeconds,
    tracks,
    checks,
    claimBoundary: MOTION_PLAN_CLAIM_BOUNDARY,
    notEvidenceFor: CLIP_NOT_EVIDENCE_FOR,
  };
}

function resolveInjected(
  primitives: Record<string, (r: PrimitiveRequest) => CompiledMotionFragment>,
  primitiveId: string,
): (r: PrimitiveRequest) => CompiledMotionFragment {
  // The injected map is built into a registry through the same pure constructor the
  // static registry uses, so duplicate-id refusal and unknown-id refusal have one home.
  const registry = createPrimitiveRegistry(
    Object.entries(primitives).map(([id, compile]) => ({ id, primitive: { compile } })),
  );
  try {
    return registry.resolvePrimitive(primitiveId).compile;
  } catch {
    throw new Error(
      `compileMotionProgram: unknown primitive id "${primitiveId}" — no injected primitive with that id, and an injected map does not fall back to the registry`,
    );
  }
}
