/**
 * Calculated resting pose (PHY9): a pose settle.py solved offline for one
 * person on one support (the pose-settle JSON: root position in the support
 * GLB frame, one local rotation per bone), applied in play as the rest pose.
 *
 * The pose is a baked file (docs/madr/0031): no physics runs here. Live
 * writers (breathing, gaze, blink, talking, lip movement) run on top of this
 * rest pose in the animation loop; the typed seated fold / supine plant /
 * arm-flex / head-pillow rules do not run for an actor carrying a pose.
 *
 * Bone names in the pose file are MPFB dotted names (`upperarm01.L`); three.js
 * drops the dots on load (`upperarm01L`), so every name goes through
 * `resolvePoseBone(sanitiseBoneName(...))` against the loaded rig.
 */
import { resolvePoseBone } from "@openclinxr/asset-registry";
import { Matrix4, type Object3D, Quaternion, Vector3 } from "three";
import { collectJointNames, findBonesBySanitisedName, sanitiseBoneName } from "@xr-pose-lib/supine-support";

export const RESTING_POSE_USER_DATA_KEY = "openClinXrRestingPose";

export type RestingPose = {
  posture: "supine" | "seated";
  supportKind: string;
  supportHeadAxis?: string | undefined;
  rootPositionSupportFrame: readonly [number, number, number];
  bones: Readonly<Record<string, readonly [number, number, number, number]>>;
  measurements?: Readonly<Record<string, unknown>> | undefined;
  failedChecks?: readonly string[] | undefined;
  warnings?: readonly string[] | undefined;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteTuple(value: unknown, length: number): number[] | undefined {
  if (!Array.isArray(value) || value.length !== length) return undefined;
  const out: number[] = [];
  for (const entry of value) {
    if (typeof entry !== "number" || !Number.isFinite(entry)) return undefined;
    out.push(entry);
  }
  return out;
}

/** Parse a settle.py pose JSON. Anything malformed is no pose (typed rules then run as before). */
export function parseRestingPose(value: unknown): RestingPose | undefined {
  if (!isRecord(value)) return undefined;
  const root = finiteTuple(value["root_position_support_frame"], 3);
  const posture = value["posture"];
  const supportKind = value["support_kind"];
  if (root === undefined || (posture !== "supine" && posture !== "seated") || typeof supportKind !== "string" || supportKind.length === 0) {
    return undefined;
  }
  const bonesRaw = value["bones"];
  if (!isRecord(bonesRaw)) return undefined;
  const bones: Record<string, readonly [number, number, number, number]> = {};
  for (const [name, quat] of Object.entries(bonesRaw)) {
    const parsed = finiteTuple(quat, 4);
    if (parsed === undefined) return undefined;
    const norm = Math.hypot(parsed[0] as number, parsed[1] as number, parsed[2] as number, parsed[3] as number);
    if (!(norm > 1e-9)) return undefined;
    bones[name] = [parsed[0] as number, parsed[1] as number, parsed[2] as number, parsed[3] as number];
  }
  if (Object.keys(bones).length === 0) return undefined;
  const strings = (key: string): string[] | undefined => {
    const raw = value[key];
    return Array.isArray(raw) && raw.every((entry) => typeof entry === "string") ? (raw as string[]) : undefined;
  };
  return {
    posture,
    supportKind,
    ...(typeof value["support_head_axis"] === "string" ? { supportHeadAxis: value["support_head_axis"] } : {}),
    rootPositionSupportFrame: [root[0] as number, root[1] as number, root[2] as number],
    bones,
    ...(isRecord(value["measurements"]) ? { measurements: value["measurements"] } : {}),
    ...(strings("failed_checks") !== undefined ? { failedChecks: strings("failed_checks") } : {}),
    ...(strings("warnings") !== undefined ? { warnings: strings("warnings") } : {}),
  };
}

const poseCache = new WeakMap<object, RestingPose | undefined>();

/** The saved pose stamped on a humanoid root, parsed once per stamp object. */
export function restingPoseOnRoot(humanoid: Object3D): RestingPose | undefined {
  const raw = humanoid.userData?.[RESTING_POSE_USER_DATA_KEY];
  if (!isRecord(raw)) return undefined;
  if (!poseCache.has(raw)) poseCache.set(raw, parseRestingPose(raw));
  return poseCache.get(raw);
}

type ResolvedRestingBones = {
  byObject: Map<Object3D, Quaternion>;
  rootObjects: Object3D[];
  rootQuaternion: Quaternion | undefined;
};

const resolvedCache = new WeakMap<object, WeakMap<Object3D, ResolvedRestingBones>>();

function normalizedQuat(value: readonly [number, number, number, number]): Quaternion {
  return new Quaternion(value[0], value[1], value[2], value[3]).normalize();
}

function isWithin(object: Object3D, ancestor: Object3D): boolean {
  for (let node: Object3D | null = object; node !== null; node = node.parent) {
    if (node === ancestor) return true;
  }
  return false;
}

function resolveRestingBones(humanoid: Object3D, pose: RestingPose): ResolvedRestingBones {
  const raw = humanoid.userData?.[RESTING_POSE_USER_DATA_KEY] as object;
  let byHumanoid = resolvedCache.get(raw);
  if (byHumanoid === undefined) {
    byHumanoid = new WeakMap();
    resolvedCache.set(raw, byHumanoid);
  }
  const hit = byHumanoid.get(humanoid);
  // A swapped rig leaves the cached bones outside this humanoid: resolve again.
  if (hit !== undefined && hit.rootObjects.length > 0 && hit.rootObjects.every((bone) => isWithin(bone, humanoid))) return hit;
  const jointNames = collectJointNames(humanoid);
  const byObject = new Map<Object3D, Quaternion>();
  const rootObjects: Object3D[] = [];
  let rootQuaternion: Quaternion | undefined;
  for (const [name, quatArray] of Object.entries(pose.bones)) {
    const resolved = resolvePoseBone(sanitiseBoneName(name), jointNames);
    if (resolved === null) continue;
    const quat = normalizedQuat(quatArray);
    for (const object of findBonesBySanitisedName(humanoid, resolved)) {
      if (!byObject.has(object)) byObject.set(object, quat);
    }
    if (sanitiseBoneName(name) === "root") {
      rootQuaternion = quat;
      for (const object of findBonesBySanitisedName(humanoid, resolved)) {
        if (!rootObjects.includes(object)) rootObjects.push(object);
      }
    }
  }
  const resolved: ResolvedRestingBones = { byObject, rootObjects, rootQuaternion };
  byHumanoid.set(humanoid, resolved);
  return resolved;
}

const supportCache = new WeakMap<Object3D, Object3D>();
const unsupportedRoots = new WeakMap<Object3D, { position: Vector3; quaternion: Quaternion; scale: Vector3 }>();

/**
 * The mounted support GLB root for this actor, if the room stage has loaded
 * it: the planned-support slot the actor's placement names (its first child
 * is the GLB scene, normalised before it is added), else the nearest planned
 * support slot to the actor slot. The nearest one is only a stand-in while the
 * named one is still loading, so it is never remembered for a named actor.
 */
export function findRestingPoseSupport(humanoid: Object3D): Object3D | undefined {
  const cached = supportCache.get(humanoid);
  if (cached?.parent) return cached;
  let sceneRoot: Object3D = humanoid;
  while (sceneRoot.parent) sceneRoot = sceneRoot.parent;
  let required: string | undefined;
  for (let node: Object3D | null = humanoid; node !== null; node = node.parent) {
    const value = node.userData?.["openClinXrRequiredSupportInstanceId"];
    if (typeof value === "string" && value.length > 0) {
      required = value;
      break;
    }
  }
  const fixtureSlotId = required !== undefined ? required.split(":").at(-1) : undefined;
  const actorPos = humanoid.parent?.getWorldPosition(new Vector3()) ?? new Vector3();
  let best: Object3D | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  let named: Object3D | undefined;
  sceneRoot.traverse((object) => {
    if (object.userData?.["openClinXrPlannedSupport"] !== true) return;
    if (fixtureSlotId !== undefined && object.userData?.["fixtureSlotId"] === fixtureSlotId) {
      named = object;
      return;
    }
    const distance = object.getWorldPosition(new Vector3()).distanceTo(actorPos);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = object;
    }
  });
  const slot = named ?? best;
  const support = slot?.children[0] ?? slot;
  if (support !== undefined && slot !== undefined && slot.children.length > 0) {
    if (named !== undefined || fixtureSlotId === undefined) supportCache.set(humanoid, support);
    return support;
  }
  return undefined;
}

/**
 * Set every resolved bone to its saved local rotation, put the root bone at
 * the saved root position, and place the humanoid so the root bone lands
 * exactly where the settle put it on the mounted support:
 * rootBoneWorld = supportWorld * poseRoot(support frame).
 * Returns the pose when the humanoid carries one (even before its support
 * has loaded — bones are still set), else undefined.
 */
export function applyRestingPoseFrame(humanoid: Object3D): RestingPose | undefined {
  const pose = restingPoseOnRoot(humanoid);
  if (pose === undefined) return undefined;
  // The caller adds breathing to the root after this call. Without a support to
  // solve against, the root must go back to where it was before the first one.
  let unsupported = unsupportedRoots.get(humanoid);
  if (unsupported === undefined) {
    unsupported = { position: humanoid.position.clone(), quaternion: humanoid.quaternion.clone(), scale: humanoid.scale.clone() };
    unsupportedRoots.set(humanoid, unsupported);
  }
  const resolved = resolveRestingBones(humanoid, pose);
  for (const [object, quat] of resolved.byObject) {
    object.quaternion.copy(quat);
  }
  const rootPosition = pose.rootPositionSupportFrame;
  for (const rootObject of resolved.rootObjects) {
    rootObject.position.set(rootPosition[0], rootPosition[1], rootPosition[2]);
  }
  const support = findRestingPoseSupport(humanoid);
  const rootObject = resolved.rootObjects[0];
  if (support !== undefined && rootObject !== undefined && resolved.rootQuaternion !== undefined) {
    humanoid.updateMatrixWorld(true);
    support.updateWorldMatrix(true, false);
    // rel: root bone in humanoid-local space after the locals above were set.
    const relative = humanoid.matrixWorld.clone().invert().multiply(rootObject.matrixWorld);
    const poseRootWorld = new Matrix4().compose(
      new Vector3(rootPosition[0], rootPosition[1], rootPosition[2]),
      resolved.rootQuaternion,
      new Vector3(1, 1, 1),
    );
    // desired humanoid world: supportWorld * poseRootWorld * rel^-1
    const desired = support.matrixWorld.clone().multiply(poseRootWorld).multiply(relative.invert());
    const parent = humanoid.parent;
    if (parent !== null) parent.updateWorldMatrix(true, false);
    const local = parent !== null ? parent.matrixWorld.clone().invert().multiply(desired) : desired;
    const position = new Vector3();
    const quaternion = new Quaternion();
    const scale = new Vector3();
    local.decompose(position, quaternion, scale);
    humanoid.position.copy(position);
    humanoid.quaternion.copy(quaternion);
    humanoid.scale.copy(scale);
    humanoid.updateMatrixWorld(true);
  } else {
    humanoid.position.copy(unsupported.position);
    humanoid.quaternion.copy(unsupported.quaternion);
    humanoid.scale.copy(unsupported.scale);
  }
  humanoid.userData["openClinXrRestingPoseState"] = {
    posture: pose.posture,
    supportKind: pose.supportKind,
    supportReady: support !== undefined,
    bonesApplied: resolved.byObject.size,
    source: "settled_pose_json_baked",
  };
  return pose;
}
