/**
 * guard-clip-compile.ts — per-region clip compilation for the guard-clip recipe (split from
 * add-missing-guard-clips.ts; one job: measure a compiled clip at its hold, close it at rest,
 * and compile one region through the motion compiler with a fingertip-target iteration).
 */

import { responseClipForBodyRegion } from "@openclinxr/scenario-fixtures/scenario-bank";
import { AVERAGE_JOINT_LIMITS } from "../../../packages/openclinxr/arena/physics-touch-contract/src/factory/habitus-tables.js";
import { type CompiledMotionClipV1, compileMotionProgram } from "../../../packages/openclinxr/motion-compiler/src/compiler.js";
import { bakeMotionProgramToGlb, readMotionGlbClipId } from "../../../packages/openclinxr/motion-compiler/src/glb-bake.js";
import { planMotionProgram } from "../../../packages/openclinxr/motion-compiler/src/index.js";
import { effectorForComplianceRegion } from "../../../packages/openclinxr/motion-compiler/src/program/compile-scenario-motion.js";
import type { DerivedSkeletonProfile } from "../../../packages/openclinxr/motion-compiler-lib/evidence/src/derive-skeleton-profile.js";
import { motionBodyRegionForComplianceRegion } from "../../../packages/openclinxr/motion-compiler-lib/program/src/motion-body-region.js";
import type { FkJoint as ProfileJoint } from "../../../packages/openclinxr/motion-compiler-lib/region-anchors/src/region-anchors.js";
import {
  type BankGuardRow, 
  CONTACT_WINDOW, FLOAT_TOLERANCE_M, MAX_JOINT_STEP_DEG,
  PALM_ANGLE_TOLERANCE_DEG, PALM_DEPTH_TOLERANCE_M, PALM_REST_TOLERANCE_M,type PatientContext, 
  PENETRATION_TOLERANCE_M, posedBodyVerts, REST_CLOSE_SECONDS, type RecipeProfile,SAMPLE_FPS, subtreeJointElements, WRIST_TARGET_TOLERANCE_M,weightsOn, 
} from "./guard-clip-context.js";
import {
  add3, angleBetweenQuats, cross3, dist3, dot3, fkPositions, fromTuple, type GuardClipToAppend, norm3, type Quat, qNorm, scale3,
  sub3, type TrackIn, toTuple, trackValueAt, unit3, type Vec3,
} from "./guard-clip-geometry.js";
import { signedDistancesToTorso, torsoDistances } from "./guard-clip-glb.js";

export type ClipMeasurement = {
  region: string;
  clipName: string;
  status: "added" | "replaced" | "skipped_existing" | "excluded";
  reasons?: string[];
  existingClipRemoved?: boolean;
  surfacePoint?: Vec3;
  surfaceNormal?: Vec3;
  clearanceM?: number;
  wristTarget?: Vec3;
  palmCentreUnsignedM?: number;
  palmCentreSignedM?: number;
  indexTipUnsignedM?: number;
  indexTipSignedM?: number;
  middleTipUnsignedM?: number;
  middleTipSignedM?: number;
  ringTipUnsignedM?: number;
  ringTipSignedM?: number;
  palmAngleDeg?: number;
  tipToGoalM?: number;
  wristToTargetM?: number;
  elbowFlexionRad?: number;
  elbowLimitRad?: number;
  shoulderBendRad?: number;
  handSignedMinM?: number;
  forearmSignedMinM?: number;
  startMaxAngleRad?: number;
  endMaxAngleRad?: number;
  maxJointStepDegAt60Fps?: number;
  maxWristStepMAt60Fps?: number;
  durationSeconds?: number;
  solvePose?: "lying" | "bind";
};

export function measureClip(args: {
  ctx: PatientContext;
  joints: readonly ProfileJoint[];
  tracks: readonly TrackIn[];
  tipBone: string;
  wristBone: string;
  elbowBone: string;
  shoulderBone: string;
  goal: Vec3;
  wristTarget: Vec3;
  surfaceNormal: Vec3;
  side: "R" | "L";
}): Omit<ClipMeasurement, "region" | "clipName" | "status"> {
  const { ctx, joints, tracks, tipBone, wristBone, elbowBone, shoulderBone, goal, wristTarget, surfaceNormal, side } = args;
  const times = tracks[0]!.times;
  const duration = times[times.length - 1]!;
  // Tracks carry the appended rest-close key, so the planned duration (the span the contact
  // window fractions scale) is the total minus that close. Sample the interpolated pose at
  // the window midpoint — inside the preserved hold — never the nearest key, which can be a
  // release key past the window end.
  const plannedDuration = Math.max(0, duration - REST_CLOSE_SECONDS);
  const holdTime = ((CONTACT_WINDOW.startFraction + CONTACT_WINDOW.endFraction) / 2) * plannedDuration;
  const emitted = new Map<string, Quat>();
  for (const track of tracks) emitted.set(track.boneName, trackValueAt(track, holdTime));
  const indexBaseBone = `finger2-1${side}`;
  const middleBaseBone = `finger3-1${side}`;
  const ringBaseBone = `finger4-1${side}`;
  const indexTipBone = `finger2-3${side}`;
  const ringTipBone = `finger4-3${side}`;
  const thumbTipBone = `finger1-3${side}`;
  const pos = fkPositions(joints, emitted, [tipBone, wristBone, elbowBone, shoulderBone, indexBaseBone, middleBaseBone, ringBaseBone, indexTipBone, ringTipBone, thumbTipBone]);
  const wrist = pos.get(wristBone)!;
  const elbow = pos.get(elbowBone)!;
  const shoulder = pos.get(shoulderBone)!;
  const tip = pos.get(tipBone)!;
  const palmCentre = scale3(add3(add3(wrist, pos.get(indexBaseBone)!), add3(pos.get(middleBaseBone)!, pos.get(ringBaseBone)!)), 0.25);
  // Palm normal: finger direction crossed with the index-to-ring line, signed by hand
  // chirality (right hand: cross(finger, index-to-ring) is palmar; left hand mirrored —
  // the same sign the bind-pose thumb offset gives, stable now that the thumb is
  // flattened into the palm plane at the hold).
  const fingerDir = unit3(sub3(tip, wrist));
  const latRaw = sub3(pos.get(ringBaseBone)!, pos.get(indexBaseBone)!);
  const latDir = unit3(sub3(latRaw, scale3(fingerDir, dot3(latRaw, fingerDir))));
  const palmNormal = scale3(unit3(cross3(fingerDir, latDir)), side === "R" ? 1 : -1);
  const inwardNormal = scale3(unit3(surfaceNormal), -1);
  const palmAngleDeg = (Math.acos(Math.min(1, Math.max(-1, dot3(palmNormal, inwardNormal)))) * 180) / Math.PI;
  const restDistances = torsoDistances([palmCentre, pos.get(indexTipBone)!, tip, pos.get(ringTipBone)!], ctx.torsoVerts, ctx.torsoTris);
  const bindPos = fkPositions(joints, new Map(), [wristBone, elbowBone, shoulderBone]);
  const restUpper = unit3(sub3(bindPos.get(elbowBone)!, bindPos.get(shoulderBone)!));
  const posedUpper = unit3(sub3(elbow, shoulder));
  const shoulderBend = Math.acos(Math.min(1, Math.max(-1, dot3(restUpper, posedUpper))));
  const v1 = sub3(shoulder, elbow); const v2 = sub3(wrist, elbow);
  const interior = Math.acos(Math.min(1, Math.max(-1, dot3(unit3(v1), unit3(v2)))));
  const elbowFlexion = Math.PI - interior;

  const posed = posedBodyVerts(ctx, emitted);
  const handEls = subtreeJointElements(ctx, `wrist.${side}`);
  const foreEls = subtreeJointElements(ctx, `lowerarm01.${side}`);
  const handMask = weightsOn(ctx, handEls);
  const foreMask = weightsOn(ctx, foreEls);
  const handVerts = posed.filter((_, i) => handMask[i]! > 0.5);
  const foreVerts = posed.filter((_, i) => foreMask[i]! > 0.5);
  const handSigned = signedDistancesToTorso(handVerts, ctx.torsoVerts, ctx.torsoTris);
  const foreSigned = signedDistancesToTorso(foreVerts, ctx.torsoVerts, ctx.torsoTris);

  const bindByBone = new Map(joints.map((j) => [j.boneName, j.bindLocalQuaternion] as const));
  let startMax = 0;
  let endMax = 0;
  for (const t of tracks) {
    const bind = bindByBone.get(t.boneName)!;
    startMax = Math.max(startMax, angleBetweenQuats(fromTuple(t.values[0]!), bind));
    endMax = Math.max(endMax, angleBetweenQuats(fromTuple(t.values[t.values.length - 1]!), bind));
  }

  let maxJointStepDeg = 0;
  let maxWristStep = 0;
  const steps = Math.max(1, Math.round(duration * SAMPLE_FPS));
  let prevWrist: Vec3 | null = null;
  let prevEmitted: Map<string, Quat> | null = null;
  for (let s = 0; s <= steps; s += 1) {
    const t = (duration * s) / steps;
    const em = new Map<string, Quat>();
    for (const track of tracks) em.set(track.boneName, trackValueAt(track, t));
    const w = fkPositions(joints, em, [wristBone]).get(wristBone)!;
    if (prevWrist !== null && prevEmitted !== null) {
      maxWristStep = Math.max(maxWristStep, dist3(w, prevWrist));
      for (const [bone, q] of em) {
        const step = angleBetweenQuats(q, prevEmitted.get(bone)!);
        maxJointStepDeg = Math.max(maxJointStepDeg, (step * 180) / Math.PI);
      }
    }
    prevWrist = w;
    prevEmitted = em;
  }

  return {
    palmCentreUnsignedM: restDistances[0]!.unsigned,
    palmCentreSignedM: restDistances[0]!.signed,
    indexTipUnsignedM: restDistances[1]!.unsigned,
    indexTipSignedM: restDistances[1]!.signed,
    middleTipUnsignedM: restDistances[2]!.unsigned,
    middleTipSignedM: restDistances[2]!.signed,
    ringTipUnsignedM: restDistances[3]!.unsigned,
    ringTipSignedM: restDistances[3]!.signed,
    palmAngleDeg,
    tipToGoalM: dist3(tip, goal),
    wristToTargetM: dist3(wrist, wristTarget),
    elbowFlexionRad: elbowFlexion,
    shoulderBendRad: shoulderBend,
    handSignedMinM: Math.min(...handSigned),
    forearmSignedMinM: Math.min(...foreSigned),
    startMaxAngleRad: startMax,
    endMaxAngleRad: endMax,
    maxJointStepDegAt60Fps: maxJointStepDeg,
    maxWristStepMAt60Fps: maxWristStep,
    durationSeconds: duration,
  };
}

export function closeTracksAtRest(tracks: readonly TrackIn[], joints: readonly ProfileJoint[]): TrackIn[] {
  const bindByBone = new Map(joints.map((j) => [j.boneName, j.bindLocalQuaternion] as const));
  return tracks.map((track) => {
    const bind = bindByBone.get(track.boneName)!;
    const prev = fromTuple(track.values[track.values.length - 1]!);
    const aligned = qNorm(bind);
    const dot = aligned.x * prev.x + aligned.y * prev.y + aligned.z * prev.z + aligned.w * prev.w;
    const rest = dot < 0 ? { x: -aligned.x, y: -aligned.y, z: -aligned.z, w: -aligned.w } : aligned;
    return {
      boneName: track.boneName,
      times: [...track.times, track.times[track.times.length - 1]! + REST_CLOSE_SECONDS],
      values: [...track.values, toTuple(rest)],
    };
  });
}

/**
 * Whole arm chain below the chest: every bone from the clavicle to the fingertips on the
 * pressed side. Bones the compiler already emits keep their solved tracks; the rest get
 * constant tracks at the bind rotation they were solved with, so playback drives the
 * entire chain (twist helpers, metacarpals, finger middles/distals included) instead of
 * leaving those bones to whatever pose the runtime happened to plant.
 */
function armChainBoneNames(joints: readonly ProfileJoint[], side: "R" | "L"): string[] {
  const present = new Set(joints.map((j) => j.boneName));
  const out: string[] = [];
  const push = (name: string): void => { if (present.has(name)) out.push(name); };
  push(`clavicle${side}`);
  push(`shoulder01${side}`);
  push(`upperarm01${side}`);
  push(`upperarm02${side}`);
  push(`lowerarm01${side}`);
  push(`lowerarm02${side}`);
  push(`wrist${side}`);
  for (let m = 1; m <= 4; m += 1) push(`metacarpal${m}${side}`);
  for (let f = 1; f <= 5; f += 1) for (let j = 1; j <= 3; j += 1) push(`finger${f}-${j}${side}`);
  return out;
}

function withWholeArmChain(tracks: readonly TrackIn[], joints: readonly ProfileJoint[], side: "R" | "L"): TrackIn[] {
  const emitted = new Set(tracks.map((t) => t.boneName));
  const duration = tracks[0]!.times[tracks[0]!.times.length - 1]!;
  const bindByBone = new Map(joints.map((j) => [j.boneName, j.bindLocalQuaternion] as const));
  const extra: TrackIn[] = [];
  for (const bone of armChainBoneNames(joints, side)) {
    if (emitted.has(bone)) continue;
    const value = toTuple(qNorm(bindByBone.get(bone)!));
    extra.push({ boneName: bone, times: [0, duration], values: [value, value] });
  }
  return [...tracks, ...extra];
}

export function compileRegionClip(args: {
  ctx: PatientContext;
  profile: RecipeProfile;
  rig: DerivedSkeletonProfile;
  region: string;
  bankRow: BankGuardRow;
  surface: { point: Vec3; normal: Vec3 };
}): { clipToAppend: GuardClipToAppend; measurement: ClipMeasurement } {
  const { ctx, profile, rig, region, bankRow, surface } = args;
  const motionRegion = motionBodyRegionForComplianceRegion(region);
  const effector = effectorForComplianceRegion(region);
  const side: "R" | "L" = effector === "handL" ? "L" : "R";
  const clipName = responseClipForBodyRegion(region);
  const tipBone = side === "L" ? "finger3-3L" : "finger3-3R";
  const wristBone = side === "L" ? rig.landmarks["handL"].boneName : rig.landmarks["handR"].boneName;
  const elbowBone = side === "L" ? rig.landmarks["forearmL"].boneName : rig.landmarks["forearmR"].boneName;
  const shoulderBone = side === "L" ? rig.landmarks["upper_armL"].boneName : rig.landmarks["upper_armR"].boneName;
  const elbowLimit = AVERAGE_JOINT_LIMITS[side === "L" ? "elbow_L" : "elbow_R"]!.max;

  const row = {
    region,
    responseKind: bankRow.responseKind ?? "guarding",
    forceThreshold: bankRow.forceThreshold ?? 0.5,
    emotionEventId: bankRow.emotionEventId ?? `guard_${region}_v1`,
    emotion: bankRow.emotion ?? "pain",
    responseClip: clipName,
    dialogueLine: bankRow.dialogueLine ?? "",
    traceTag: bankRow.traceTag ?? `clinical_touch_guard_${region}`,
  };
  // Solve against the lying torso when the context carries one: spine joints rest at
  // their planted lying locals, arm joints at bind, matching the pose the clip plays in.
  const solveJoints = ctx.baseOverrides.size > 0
    ? profile.joints.map((j) => {
      const lying = ctx.baseOverrides.get(j.boneName);
      return lying ? { ...j, bindLocalQuaternion: lying } : j;
    })
    : profile.joints;
  const solveProfile = { ...profile, joints: solveJoints };

  const scenarioId = String(bankRow.__scenarioId ?? "guard_clip_recipe_v1");
  const actorId = String(bankRow.__actorId ?? "patient");
  const program = planMotionProgram({
    scenarioId,
    actorId,
    touchResponses: [row],
    placement: { supportSurface: "stretcher" },
  });

  let durationOverrideMs: number | undefined;
  // The wrist target travels as the contact SURFACE point (the guard solves the wrist to the
  // surface point and orients the hand to its normal); the buried anchor proxy sits one step
  // behind it along the inward normal so the facing check reads outward.
  const compileWith = (target: Vec3, withContact: boolean): CompiledMotionClipV1 => {
    const anchorProxy = sub3(target, scale3(surface.normal, 0.05));
    const prof = {
      ...solveProfile,
      regionAnchors: { ...profile.regionAnchors, [motionRegion]: anchorProxy },
      regionSurfaces: { [motionRegion]: { point: target, outwardNormal: surface.normal } },
    };
    const prog = structuredClone(program);
    if (durationOverrideMs !== undefined) prog.actions[0].timing.durationMs = durationOverrideMs;
    if (withContact) {
      prog.actions[0].constraints = [{
        kind: "contact",
        effector,
        target: { kind: "body_region", id: motionRegion },
        positionToleranceMeters: CONTACT_WINDOW.positionToleranceMeters,
        startFraction: CONTACT_WINDOW.startFraction,
        endFraction: CONTACT_WINDOW.endFraction,
        penetrationToleranceMeters: CONTACT_WINDOW.penetrationToleranceMeters,
        preserveWhileActive: true,
      }];
    }
    return compileMotionProgram({ program: prog, skeletonProfile: prof });
  };
  const palmCentreAt = (tracks: readonly TrackIn[]): Vec3 => {
    const duration = tracks[0]!.times[tracks[0]!.times.length - 1]!;
    const t = ((CONTACT_WINDOW.startFraction + CONTACT_WINDOW.endFraction) / 2) * duration;
    const em = new Map<string, Quat>();
    for (const track of tracks) em.set(track.boneName, trackValueAt(track, t));
    const bones = [wristBone, `finger2-1${side}`, `finger3-1${side}`, `finger4-1${side}`];
    const p = fkPositions(solveProfile.joints, em, bones);
    return scale3(bones.reduce((acc, b) => add3(acc, p.get(b)!), { x: 0, y: 0, z: 0 }), 0.25);
  };

  // Ascending clearance grid. Growing clearance moves the whole hand out along the surface
  // normal: signed distances rise (penetration clears) while unsigned distances of points
  // already off the surface rise too (float worsens), so the passing window — if one
  // exists — is a narrow band. Walk the grid upward and stop at the first clearance with
  // no penetration (and elbow inside its limit): that is the best this region can do, and
  // if the rest/float gates fail there no larger clearance rescues it. (The GUARD1
  // grow/shrink loop oscillated between its penetration and float branches; a grid walk
  // cannot, and its steps are fine enough not to jump over the band.)
  // Half-millimetre steps through the usual passing band: on the bent torso the window
  // between penetration and fingertip float can be narrower than a millimetre.
  const CLEARANCE_GRID_M = [
    0.006, 0.009, 0.012,
    ...Array.from({ length: 41 }, (_, i) => 0.014 + i * 0.0005),
    0.039, 0.045, 0.052, 0.06, 0.07, 0.082,
  ];
  let measuredClearance = CLEARANCE_GRID_M[0]!;
  let warmTarget: Vec3 | null = null;
  let durationRetries = 0;
  let lastMeasurement: ReturnType<typeof measureClip> | null = null;
  let lastTracks: TrackIn[] = [];
  let lastTarget: Vec3 = surface.point;
  const reasons: string[] = [];

  for (let gridIndex = 0; gridIndex < CLEARANCE_GRID_M.length; gridIndex += 1) {
    const clearance = CLEARANCE_GRID_M[gridIndex]!;
    measuredClearance = clearance;
    const goal: Vec3 = add3(surface.point, scale3(surface.normal, clearance));
    let target: Vec3 = warmTarget ?? add3(surface.point, scale3(surface.normal, 0.12));
    // Damped palm-centre iteration on the wrist target (compiler solves each round, contact
    // path included so the wrist orientation the gates will judge is the one iterated on).
    // Keep the best target seen: an unreachable goal makes the iteration walk away, and the
    // least-bad target is the honest measurement to gate on.
    let bestTarget = target;
    let bestErr = Infinity;
    for (let iter = 0; iter < 10; iter += 1) {
      const probeClip = compileWith(target, true);
      const probeTracks: TrackIn[] = probeClip.tracks.map((t) => ({ boneName: t.boneName, times: [...t.times], values: t.values.map((v: readonly number[]) => [...v]) }));
      const err = sub3(goal, palmCentreAt(probeTracks));
      if (norm3(err) < bestErr) { bestErr = norm3(err); bestTarget = target; }
      if (norm3(err) < 0.004) break;
      target = add3(target, scale3(err, 0.6));
    }
    target = bestTarget;
    warmTarget = target;
    lastTarget = target;
    const contactClip = compileWith(target, true);
    const tracks: TrackIn[] = withWholeArmChain(closeTracksAtRest(
      contactClip.tracks.map((t) => ({ boneName: t.boneName, times: [...t.times], values: t.values.map((v: readonly number[]) => [...v]) })),
      solveProfile.joints,
    ), solveProfile.joints, side);
    lastTracks = tracks;
    lastMeasurement = measureClip({ ctx, joints: solveProfile.joints, tracks, tipBone, wristBone, elbowBone, shoulderBone, goal, wristTarget: target, surfaceNormal: surface.normal, side });
    const m = lastMeasurement;
    // Duration scaling: poses are duration-independent (contact fractions fix the key
    // poses), so stretching the clip slows the approach/release until the per-frame joint
    // step meets the repo's 6-degree limit without moving the hand.
    if (m.maxJointStepDegAt60Fps! > MAX_JOINT_STEP_DEG - 0.2 && durationRetries < 4) {
      const plannedMs = Number(program.actions[0].timing.durationMs ?? 900);
      const currentMs = durationOverrideMs ?? plannedMs;
      const scaledMs = Math.ceil((currentMs * m.maxJointStepDegAt60Fps!) / 5.5);
      if (scaledMs !== currentMs && scaledMs <= 4000) {
        durationOverrideMs = scaledMs;
        durationRetries += 1;
        gridIndex -= 1;
        continue;
      }
    }
    // An unreachable wrist target means the goal is out of the arm's reach; stop and let
    // the gates judge this measurement.
    if (m.wristToTargetM! > WRIST_TARGET_TOLERANCE_M) break;
    const worstPenetration = Math.min(m.handSignedMinM!, m.forearmSignedMinM!, m.palmCentreSignedM!, m.indexTipSignedM!, m.middleTipSignedM!, m.ringTipSignedM!);
    if (worstPenetration < -PENETRATION_TOLERANCE_M) continue;
    if (m.elbowFlexionRad! > elbowLimit && gridIndex + 1 < CLEARANCE_GRID_M.length) continue;
    break;
  }

  const m = lastMeasurement!;
  const restChecks: readonly [string, number, number][] = [
    ["palm centre", m.palmCentreUnsignedM!, m.palmCentreSignedM!],
    ["index fingertip", m.indexTipUnsignedM!, m.indexTipSignedM!],
    ["middle fingertip", m.middleTipUnsignedM!, m.middleTipSignedM!],
    ["ring fingertip", m.ringTipUnsignedM!, m.ringTipSignedM!],
  ];
  for (const [label, unsigned, signed] of restChecks) {
    if (unsigned > PALM_REST_TOLERANCE_M) reasons.push(`${label} rests ${unsigned.toFixed(4)} m from the clothed surface (limit ${PALM_REST_TOLERANCE_M} m)`);
    if (signed < -PALM_DEPTH_TOLERANCE_M) reasons.push(`${label} is ${(-signed).toFixed(4)} m deeper than the clothed surface (limit ${PALM_DEPTH_TOLERANCE_M} m)`);
  }
  if (m.palmAngleDeg! > PALM_ANGLE_TOLERANCE_DEG) reasons.push(`palm normal is ${m.palmAngleDeg!.toFixed(1)} deg off the inward surface normal (limit ${PALM_ANGLE_TOLERANCE_DEG} deg)`);
  if (m.wristToTargetM! > WRIST_TARGET_TOLERANCE_M) reasons.push(`wrist misses its solved target by ${m.wristToTargetM!.toFixed(4)} m (limit ${WRIST_TARGET_TOLERANCE_M} m)`);
  if (m.elbowFlexionRad! > elbowLimit) reasons.push(`elbow flexion ${m.elbowFlexionRad!.toFixed(3)} rad exceeds average habitus limit ${elbowLimit} rad`);
  if (m.shoulderBendRad! > 2.0) reasons.push(`shoulder bend ${m.shoulderBendRad!.toFixed(3)} rad exceeds engineering clamp 2.0 rad`);
  if (m.handSignedMinM! < -PENETRATION_TOLERANCE_M) reasons.push(`hand penetrates torso by ${(-m.handSignedMinM!).toFixed(4)} m (limit ${PENETRATION_TOLERANCE_M} m)`);
  if (m.handSignedMinM! > FLOAT_TOLERANCE_M) reasons.push(`hand floats ${m.handSignedMinM!.toFixed(4)} m off the torso (limit ${FLOAT_TOLERANCE_M} m)`);
  if (m.forearmSignedMinM! < -PENETRATION_TOLERANCE_M) reasons.push(`forearm penetrates torso by ${(-m.forearmSignedMinM!).toFixed(4)} m (limit ${PENETRATION_TOLERANCE_M} m)`);
  if (m.maxJointStepDegAt60Fps! > MAX_JOINT_STEP_DEG) reasons.push(`max joint step ${m.maxJointStepDegAt60Fps!.toFixed(2)} deg/frame at 60 fps (limit ${MAX_JOINT_STEP_DEG} deg)`);
  if (m.startMaxAngleRad! > 0.01) reasons.push(`start pose is ${m.startMaxAngleRad!.toFixed(4)} rad from bind (limit 0.01 rad)`);
  if (m.endMaxAngleRad! > 0.01) reasons.push(`end pose is ${m.endMaxAngleRad!.toFixed(4)} rad from bind (limit 0.01 rad)`);

  const measurement: ClipMeasurement = {
    region,
    clipName,
    status: reasons.length === 0 ? "added" : "excluded",
    ...(reasons.length > 0 ? { reasons } : {}),
    surfacePoint: surface.point,
    surfaceNormal: surface.normal,
    clearanceM: measuredClearance,
    wristTarget: lastTarget,
    ...m,
  };

  // Bake validation on the final (rest-closed) tracks.
  const baked = bakeMotionProgramToGlb({
    clipId: clipName,
    compileIdentity: { deterministicSeed: `guard-recipe-${region}` },
    tracks: lastTracks.map((t) => ({ property: "rotationAbsoluteNodeLocal" as const, boneName: t.boneName, canonicalLandmark: motionRegion, interpolation: "LINEAR" as const, times: t.times, values: t.values })),
  });
  const readback = readMotionGlbClipId(baked);
  if (readback !== clipName) throw new Error(`add-missing-guard-clips: bake readback clipId ${readback} != ${clipName}`);

  return { clipToAppend: { clipName, tracks: lastTracks }, measurement };
}
