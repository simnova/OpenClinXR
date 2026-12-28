/**
 * What a person does while doing nothing: small joint movements on top of the pose they already
 * hold. It replaces moving, tilting and stretching the whole person, which read as floating.
 *
 * `idle-life-clips.json` is made by `tools/openclinxr/motion-service/make_idles.py` from Kimodo
 * clips. It holds changes from an average pose, so one file fits every body and every chair. Feet
 * are put back where the pose had them, and so are a seated person's hands. A lying person only
 * breathes: their back rests on the support.
 *
 * Runs after the pose writers and before gaze, speech and exam movements. Everything written here
 * is taken off again at the start of the next frame (`liftIdleLife`), so nothing builds up on bones
 * no other writer resets.
 */
import { findBonesBySanitisedName, sanitiseBoneName } from "@openclinxr/xr-pose";
import { Quaternion, Vector3, type Object3D } from "three";
import idleClips from "./idle-life-clips.json" with { type: "json" };

type IdlePosture = "standing" | "seated" | "lying";
type IdleClip = { hips: number[]; rotations: Record<string, number[]> };

export type IdleLifeInput = {
  root: Object3D;
  actorId: string;
  posture: IdlePosture;
  /** The actor's own idle clock, seconds. */
  t: number;
  deltaSeconds: number;
  /** False while the actor walks: the walk owns the body, and idle fades out and back in. */
  still: boolean;
  /** False for anyone who has walked: walking and turning code keeps their legs between frames. */
  legsFree: boolean;
  /** Extra upper-body lean, radians: forward, and toward the person's right. */
  leanForward: number;
  leanSide: number;
  breathsPerSecond: number;
};

const SCALE = 1e-4;
const FADE_SECONDS = 0.6;
/** Top-down, each bone after the one above it. */
const ROTATED = ["spine05", "spine03", "spine01", "neck02", "head", "upperarm01.L", "upperarm01.R", "lowerarm01.L", "lowerarm01.R"];
const LEANING = new Set(["spine05", "spine03", "spine01"]);
/** Quiet breath: forward travel of each spine joint relative to the one below, metres at 0.9 m hip height. */
const BREATH_FORWARD: ReadonlyArray<readonly [string, number]> = [["spine05", 0.002], ["spine04", 0.003], ["spine03", 0.004], ["spine02", -0.006], ["spine01", -0.002], ["neck02", -0.001]];
const LEGS = ["L", "R"].map((s) => [`upperleg01.${s}`, `lowerleg01.${s}`, `foot.${s}`] as const);
const ARMS = ["L", "R"].map((s) => [`upperarm01.${s}`, `lowerarm01.${s}`, `wrist.${s}`] as const);

/** Joint names of the older skeleton still used by some shipped people. */
const OLDER_NAMES: Readonly<Record<string, string>> = {
  root: "pelvis", spine05: "spine", spine03: "chest", neck02: "neck",
  upperarm01: "upper_arm", lowerarm01: "forearm", wrist: "hand", upperleg01: "thigh", lowerleg01: "shin",
};

type Written = { object: Object3D; before: Quaternion; after: Quaternion; beforePos: Vector3; afterPos: Vector3 };
const written = new WeakMap<Object3D, Written[]>();
const weights = new WeakMap<Object3D, number>();

/** Take last frame's idle off again. A bone some other writer has set since is left alone. */
export function liftIdleLife(root: Object3D): void {
  for (const w of written.get(root) ?? []) {
    if (w.object.quaternion.equals(w.after)) w.object.quaternion.copy(w.before);
    if (w.object.position.equals(w.afterPos)) w.object.position.copy(w.beforePos);
  }
  written.delete(root);
}

const at = (o: Object3D): Vector3 => new Vector3().setFromMatrixPosition(o.matrixWorld);

/** The joints this module reads or turns, with everything between them, parents first. */
let chain: Object3D[] = [];

/** Bring the chain below a joint up to date. The renderer does the rest of the body (fingers, face) once. */
function settle(from: Object3D): void {
  const moved = new Set<Object3D | null>([from.parent]);
  for (const o of chain) {
    if (o !== from && !(moved.has(o.parent) && o.parent !== from.parent)) continue;
    o.updateMatrix();
    if (o.parent) o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix);
    moved.add(o);
  }
}

/**
 * Call after the last body writer of the frame. An exam movement composes on top of this frame's
 * idle; what it wrote is lifted together with the idle, or next frame's idle and movement would
 * each build on the other's result.
 */
export function keepIdleLiftable(root: Object3D): void {
  for (const w of written.get(root) ?? []) {
    w.after.copy(w.object.quaternion);
    w.afterPos.copy(w.object.position);
  }
}

/** World rotation as the chain last settled it; `getWorldQuaternion` would walk up the whole tree. */
const quat = (o: Object3D): Quaternion => {
  const q = new Quaternion();
  o.matrixWorld.decompose(new Vector3(), q, new Vector3());
  return q;
};

/** Turn a joint by a rotation given in world directions. */
function turn(joint: Object3D, by: Quaternion): void {
  const parent = joint.parent ? quat(joint.parent) : new Quaternion();
  joint.quaternion.premultiply(parent.clone().invert().multiply(by).multiply(parent)).normalize();
  settle(joint);
}

function shift(joint: Object3D, world: Vector3): void {
  const target = at(joint).add(world);
  joint.position.copy(joint.parent ? target.applyMatrix4(joint.parent.matrixWorld.clone().invert()) : target);
  settle(joint);
}

/** Bend and aim a limb so its end is back at `target` with the direction it had. */
function putBack(top: Object3D, middle: Object3D, end: Object3D, target: Vector3, direction: Quaternion): void {
  const [a, b, c] = [at(top), at(middle), at(end)];
  const [upper, lower] = [a.distanceTo(b), b.distanceTo(c)];
  const reach = Math.min(Math.max(a.distanceTo(target), Math.abs(upper - lower) + 1e-5), (upper + lower) * 0.9999);
  const [toTop, toEnd] = [a.clone().sub(b), c.clone().sub(b)];
  const hinge = toTop.clone().cross(toEnd);
  // A dead straight limb has no bend direction of its own; it can already only be aimed.
  if (hinge.length() > 1e-5 * upper * lower) {
    const wanted = Math.acos(Math.min(1, Math.max(-1, (upper * upper + lower * lower - reach * reach) / (2 * upper * lower))));
    turn(middle, new Quaternion().setFromAxisAngle(hinge.normalize(), wanted - toTop.angleTo(toEnd)));
  }
  turn(top, new Quaternion().setFromUnitVectors(at(end).sub(a).normalize(), target.clone().sub(a).normalize()));
  turn(end, direction.clone().multiply(quat(end).invert()));
}

/** Clip values at a time, smoothly between samples and round the loop. */
function sample(values: readonly number[], seconds: number): Vector3 {
  const n = values.length / 3;
  const x = (((seconds * idleClips.samplesPerSecond) % n) + n) % n;
  const [i, u] = [Math.floor(x), x - Math.floor(x)];
  const v = (axis: number, k: number): number => values[((i + k + n) % n) * 3 + axis] ?? 0;
  const spline = (axis: number): number => {
    const [p, q, r, s] = [v(axis, -1), v(axis, 0), v(axis, 1), v(axis, 2)];
    return SCALE * (q + 0.5 * u * (r - p + u * (2 * p - 5 * q + 4 * r - s + u * (3 * (q - r) + s - p))));
  };
  return new Vector3(spline(0), spline(1), spline(2));
}

/** Two of the posture's clips at different speeds, slowly traded: people differ and nobody visibly repeats. */
function idleAt(posture: "standing" | "seated", actorId: string, t: number): (pick: (clip: IdleClip) => readonly number[]) => Vector3 {
  const clips = idleClips.clips[posture] as IdleClip[];
  let seed = 7;
  for (const ch of actorId) seed = (seed * 31 + ch.charCodeAt(0)) % 9973;
  const [first, second] = [clips[seed % clips.length] as IdleClip, clips[(seed + 1) % clips.length] as IdleClip];
  const share = 0.5 + 0.35 * Math.sin(t * 0.09 + seed);
  return (pick) => sample(pick(first), t * 0.93 + seed).multiplyScalar(share).add(sample(pick(second), t * 0.71 + seed * 2).multiplyScalar(1 - share));
}

/** 0 empty to 1 full: in, out a little slower, then a short rest. */
export function quietBreath(phase: number): number {
  const p = phase - Math.floor(phase);
  const s = (x: number): number => x * x * (3 - 2 * x);
  if (p < 0.38) return s(p / 0.38);
  return p < 0.85 ? s(1 - (p - 0.38) / 0.47) : 0;
}

export function applyIdleLife(input: IdleLifeInput): void {
  const { root, posture, t } = input;
  const step = input.deltaSeconds / FADE_SECONDS;
  const weight = Math.min(1, Math.max(0, (weights.get(root) ?? (input.still ? 1 : 0)) + (input.still ? step : -step)));
  weights.set(root, weight);
  if (weight === 0) return;

  const find = (name: string): Object3D[] => {
    const hit = findBonesBySanitisedName(root, sanitiseBoneName(name));
    const [part = "", end] = name.split(".");
    const older = hit.length === 0 ? OLDER_NAMES[part] : undefined;
    return older === undefined ? hit : findBonesBySanitisedName(root, sanitiseBoneName(end === undefined ? older : `${older}.${end}`));
  };
  const bone = (name: string): Object3D | undefined => find(name)[0];
  const [left, right, spine, neck] = [bone("upperarm01.L"), bone("upperarm01.R"), bone("spine05"), bone("neck02")];
  if (!left || !right || !spine || !neck) return;
  const names = new Set([...ROTATED, ...BREATH_FORWARD.map(([name]) => name), ...LEGS.flat(), ...ARMS.flat(), "root"]);
  const touched: Array<{ objects: Object3D[]; before: Quaternion; beforePos: Vector3 }> = [];
  for (const name of names) {
    const objects = find(name);
    if (objects[0]) touched.push({ objects, before: objects[0].quaternion.clone(), beforePos: objects[0].position.clone() });
  }
  const depth = new Map<Object3D, number>();
  const depthOf = (o: Object3D): number => {
    if (o === root) return 0;
    const known = depth.get(o) ?? (o.parent ? depthOf(o.parent) + 1 : 0);
    depth.set(o, known);
    return known;
  };
  for (const { objects } of touched) depthOf(objects[0] as Object3D);
  chain = [...depth].sort((a, b) => a[1] - b[1]).map(([o]) => o);
  root.updateWorldMatrix(true, false);
  for (const o of chain) {
    o.updateMatrix();
    if (o.parent) o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix);
  }
  const up = new Vector3(0, 1, 0);
  const side = at(left).sub(at(right));
  const chest = side.clone().cross(at(neck).sub(at(spine))).normalize();
  side.setY(0).normalize();
  const facing = side.clone().cross(up);
  const hipHeight = Math.max(0.3, (bone("lowerleg01.L") && bone("foot.L") && bone("upperleg01.L"))
    ? at(bone("upperleg01.L") as Object3D).distanceTo(at(bone("lowerleg01.L") as Object3D)) + at(bone("lowerleg01.L") as Object3D).distanceTo(at(bone("foot.L") as Object3D))
    : 0.9);
  const inWorld = (v: Vector3): Vector3 =>
    side.clone().multiplyScalar(v.x).addScaledVector(up, v.y).addScaledVector(facing, v.z);

  const pinned = (posture === "standing" && input.legsFree ? LEGS : posture === "seated" ? ARMS : []).flatMap((limb) => {
    const [top, middle, end] = limb.map(bone);
    return top && middle && end ? [{ top, middle, end, target: at(end), direction: quat(end) }] : [];
  });

  if (posture !== "lying") {
    const idle = idleAt(posture, input.actorId, t);
    const hips = bone("root");
    if (posture === "standing" && input.legsFree && hips && pinned.length === 2) {
      shift(hips, inWorld(idle((clip) => clip.hips)).multiplyScalar(weight * hipHeight));
      // Never ask a leg to reach further than it is long: the heel would leave the floor.
      const short = Math.max(...pinned.map((p) => at(p.top).distanceTo(p.target) - 0.999 * (at(p.top).distanceTo(at(p.middle)) + at(p.middle).distanceTo(at(p.end)))));
      if (short > 0) shift(hips, up.clone().multiplyScalar(-short));
    }
    for (const name of ROTATED) {
      const joint = bone(name);
      if (!joint) continue;
      const by = idle((clip) => clip.rotations[name] ?? [0, 0, 0]).multiplyScalar(weight);
      if (LEANING.has(name)) by.add(new Vector3(input.leanForward / 3, 0, input.leanSide / 3).multiplyScalar(weight));
      const angle = by.length();
      if (angle > 1e-7) turn(joint, new Quaternion().setFromAxisAngle(inWorld(by).normalize(), angle));
    }
  }
  const breath = quietBreath(t * input.breathsPerSecond) * weight * (hipHeight / 0.9);
  for (const [name, metres] of BREATH_FORWARD) {
    const joint = bone(name);
    if (joint) shift(joint, chest.clone().multiplyScalar(metres * breath));
  }
  for (const p of pinned) putBack(p.top, p.middle, p.end, p.target, p.direction);

  // Outfits and detail levels may carry their own copy of the skeleton: give every copy the same pose.
  const done: Written[] = [];
  for (const { objects, before, beforePos } of touched) {
    const [lead] = objects;
    if (!lead || (lead.quaternion.equals(before) && lead.position.equals(beforePos))) continue;
    for (const object of objects) {
      const own = object === lead ? { before, beforePos } : { before: object.quaternion.clone(), beforePos: object.position.clone() };
      object.quaternion.copy(lead.quaternion);
      object.position.copy(lead.position);
      done.push({ object, ...own, after: lead.quaternion.clone(), afterPos: lead.position.clone() });
    }
  }
  written.set(root, done);
}
