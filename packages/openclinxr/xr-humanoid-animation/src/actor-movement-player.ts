/**
 * PHY11: plays ONE checked exam-movement clip per actor in the frame loop.
 *
 * The clip arrives already validated (xr-station `validateActorMovementResponse`:
 * 30 fps, flat xyz rotvec per bone, checks passed). The loop calls
 * `stepActorMovementPlayer` AFTER every other body writer (mixer, resting pose,
 * idle/role posture, seated/supine pose, locomotion drive, gaze/viseme, speech
 * cue) and before skinning, so the movement is the last writer of its bones.
 *
 * Semantics:
 * - Target per bone = the pose the loop produced THIS frame for that bone,
 *   composed with the clip delta: `base * R(rotvec(t))`. For a resting-pose
 *   actor the base IS the saved resting local (re-applied every frame before
 *   this), so this is exactly `resting_local * R(rotvec)`. For a standing
 *   actor the base is that frame's mixer/idle pose; only clip bones change.
 * - At most one movement per actor. A newer clip replaces the running one:
 *   the crossfade starts from the quaternions displayed at replacement time
 *   (snapshotted at enqueue, between frames, while the bones still hold the
 *   last rendered pose). Bones the old clip drove but the new one does not
 *   fade back to the frame base and are then left to the other writers.
 * - Start and end crossfades are quaternion slerps with an adaptive duration:
 *   `T = maxAngleDeg / 180` seconds (min 0.3 s), so the smoothstep's peak
 *   angular speed is `angle * 1.5 / T <= 270 deg` per SECOND of loop time
 *   (PHY11b: speeds are per second, never per frame, so playback speed and
 *   poses at a given time do not depend on the frame rate).
 * - Station close / case change: the loop calls
 *   `reconcileActorMovementPlayers` with the live slots each frame; a
 *   movement whose actor or root is gone is stopped there (claims released,
 *   player state dropped, refused `case_changed`), so no module state from
 *   a closed station survives into the next case.
 * - While active (including fades) the driven bones are claimed at weight 1
 *   via `declareOwnedChains`; the clinical-idle pass then skips them entirely
 *   (verified against the real idle code in the PHY11 tests).
 * - Walking: a movement that has not started applying while the actor walks
 *   is refused (reason "walking"); one already playing fades out. Applying a
 *   clip delta on top of a locomotion take is not safe (the walk clip owns
 *   the upper body through its own claim), so play stands down.
 * - Refusals (wrong actor, stale generation, unknown bone, invalid clip)
 *   write nothing and are reported as evidence events. The default listener
 *   merges into `window.__openClinXrActorMovement`; a listener set with
 *   `setActorMovementEvidenceListener` replaces that (tests).
 *
 * Time comes from the loop's clock: `deltaSeconds` accumulated per step.
 * Nothing here reads the wall clock.
 */
import { resolvePoseBone } from "@openclinxr/asset-registry";
import {
  collectJointNames,
  declareOwnedChains,
  findBonesBySanitisedName,
  releaseOwnedChains,
  sanitiseBoneName,
} from "@openclinxr/xr-pose";
import { Quaternion, Vector3, type Object3D } from "three";

export type ActorMovementPlaybackState = "playing" | "finished" | "replaced" | "refused";

export type ActorMovementPlaybackEvent = {
  actorId: string;
  movementId: string | null;
  playback: ActorMovementPlaybackState;
  reason?: string;
};

export type ActorMovementClipInput = {
  frames: number;
  fps: number;
  tracks: Readonly<Record<string, readonly number[]>>;
  /**
   * PHY14: optional bounded translation track (deep-breath only): local
   * bone offsets in metres (parent space), flat xyz per frame. Per-frame
   * vector norm at most MAX_TRANSLATION_M or the clip is refused. Bones
   * without a translation entry never have their position written, so
   * rotation-only clips play exactly as before.
   */
  translations?: Readonly<Record<string, readonly number[]>>;
};

/** PHY14 bound for one frame of translation offset (matches the service). */
const MAX_TRANSLATION_M = 0.05;

export type EnqueueActorMovementInput = {
  actorId: string;
  movementId?: string | null;
  clip: ActorMovementClipInput;
  /** Case generation captured when the utterance was sent; a mismatch refuses. */
  generation?: string;
};

export type EnqueueActorMovementResult = {
  playback: "playing" | "refused";
  reason?: string;
};

const OWNER_ID = "openclinxr.actor-movement-player";
const MIN_FADE_S = 0.3;
const MAX_FADE_S = 1.2;
/** Peak smoothstep speed is angleDeg * 1.5 / T; T = angle/180 keeps it <= 270 deg/s. */
const FADE_DEG_PER_SECOND = 180;
/**
 * Slew limit in degrees per SECOND of loop time (PHY11b: was 5 deg per
 * frame, which made the same clip play at 150 deg/s at 30 fps and
 * 450 deg/s at 90 fps). 300 deg/s is 5 deg per frame at 60 fps (the old
 * per-frame cap and inside the 6 deg/frame-at-60fps spec), now independent
 * of frame rate: the allowed step each frame is 300 * deltaSeconds.
 */
const MAX_STEP_DEG_PER_SECOND = 300;

type ResolvedBone = {
  /** Rotation track values, or null for a translation-only bone. */
  values: readonly number[] | null;
  translationValues: readonly number[] | null;
  objects: Object3D[];
  names: string[];
};

type OrphanBones = {
  objects: Object3D[];
  start: Map<Object3D, Quaternion>;
  startPos: Map<Object3D, Vector3>;
  /** Objects the previous clip translated (their positions fade back). */
  posObjects: Set<Object3D>;
  names: string[];
  done: boolean;
};

type PlayerState = {
  actorId: string;
  movementId: string | null;
  root: Object3D;
  bones: ResolvedBone[];
  orphans: OrphanBones[];
  fps: number;
  frames: number;
  durationSeconds: number;
  phase: "in" | "main" | "out";
  elapsedSeconds: number;
  fadeElapsedSeconds: number;
  fadeSeconds: number;
  startQuats: Map<Object3D, Quaternion>;
  startPos: Map<Object3D, Vector3>;
  outQuats: Map<Object3D, Quaternion>;
  outPos: Map<Object3D, Vector3>;
  outFadeSeconds: number;
  lastWritten: Map<Object3D, Quaternion>;
  /** The writer pose captured last step per bone (see frameBaseOf). */
  lastBase: Map<Object3D, Quaternion>;
  lastWrittenPos: Map<Object3D, Vector3>;
  lastBasePos: Map<Object3D, Vector3>;
  /** Positions a replaced clip translated that this clip does not: fade back to base, never freeze. */
  posFadeOut: Array<{ object: Object3D; startPos: Vector3 }>;
  appliedOnce: boolean;
};

const states = new Map<string, PlayerState>();
const rootsByActorId = new Map<string, Object3D>();
let currentGeneration: string | undefined;
let evidenceListener: ((event: ActorMovementPlaybackEvent) => void) | undefined;

function emit(event: ActorMovementPlaybackEvent): void {
  if (evidenceListener !== undefined) {
    evidenceListener(event);
    return;
  }
  const host = globalThis as { __openClinXrActorMovement?: Record<string, unknown> };
  const existing = host.__openClinXrActorMovement;
  host.__openClinXrActorMovement = {
    ...(existing !== undefined && typeof existing === "object" ? existing : {}),
    actorId: event.actorId,
    movementId: event.movementId,
    playback: event.playback,
    ...(event.reason !== undefined ? { reason: event.reason } : {}),
  };
}

export function setActorMovementEvidenceListener(
  listener: ((event: ActorMovementPlaybackEvent) => void) | undefined,
): void {
  evidenceListener = listener;
}

export function setActorMovementGeneration(generation: string): void {
  currentGeneration = generation;
}

/**
 * PHY11b: stop movements whose actor left the station or whose root was
 * replaced by a new case. The animation loop calls this with the live
 * slots every frame, before stepping them. Claims are released on the old
 * root, the playing state is dropped, and the scene registry forgets the
 * actor, so nothing from a closed station survives in the module maps.
 */
export function reconcileActorMovementPlayers(
  active: ReadonlyArray<{ actorId: string; root: Object3D }>,
): void {
  const live = new Map(active.map((entry) => [entry.actorId, entry.root] as const));
  for (const [actorId, state] of [...states]) {
    const root = live.get(actorId);
    if (root === undefined || root !== state.root) {
      releaseOwnedChains(state.root, OWNER_ID);
      states.delete(actorId);
      emit({ actorId, movementId: state.movementId, playback: "refused", reason: "case_changed" });
    }
  }
  for (const actorId of [...rootsByActorId.keys()]) {
    if (!live.has(actorId)) rootsByActorId.delete(actorId);
  }
  for (const [actorId, root] of live) rootsByActorId.set(actorId, root);
}

/** Test isolation: drop every queued/playing movement and the scene registry. */
export function clearActorMovementPlayer(): void {
  states.clear();
  rootsByActorId.clear();
  currentGeneration = undefined;
  evidenceListener = undefined;
}

function smoothstep01(u: number): number {
  const clamped = Math.min(1, Math.max(0, u));
  return clamped * clamped * (3 - 2 * clamped);
}

function quatFromRotvec(x: number, y: number, z: number): Quaternion {
  const angle = Math.hypot(x, y, z);
  if (!(angle > 1e-12)) return new Quaternion(0, 0, 0, 1);
  const half = angle / 2;
  const scale = Math.sin(half) / angle;
  return new Quaternion(x * scale, y * scale, z * scale, Math.cos(half));
}

function angleDegBetween(a: Quaternion, b: Quaternion): number {
  const dot = Math.min(1, Math.abs(a.dot(b)));
  return (2 * Math.acos(dot) * 180) / Math.PI;
}

function fadeSecondsFor(maxAngleDeg: number): number {
  return Math.min(MAX_FADE_S, Math.max(MIN_FADE_S, maxAngleDeg / FADE_DEG_PER_SECOND));
}

function deltaQuatAt(values: readonly number[], frames: number, fps: number, timeSeconds: number): Quaternion {
  const clamped = Math.min(Math.max(timeSeconds, 0), (frames - 1) / fps);
  const pos = clamped * fps;
  const index = Math.floor(pos);
  const frac = pos - index;
  const a = index * 3;
  const b = Math.min(index + 1, frames - 1) * 3;
  return quatFromRotvec(
    (values[a] as number) + ((values[b] as number) - (values[a] as number)) * frac,
    (values[a + 1] as number) + ((values[b + 1] as number) - (values[a + 1] as number)) * frac,
    (values[a + 2] as number) + ((values[b + 2] as number) - (values[a + 2] as number)) * frac,
  );
}

function refuse(input: { actorId: string; movementId?: string | null }, reason: string): EnqueueActorMovementResult {
  emit({ actorId: input.actorId, movementId: input.movementId ?? null, playback: "refused", reason });
  return { playback: "refused", reason };
}

function snapshotOf(objects: readonly Object3D[]): Map<Object3D, Quaternion> {
  const snapshot = new Map<Object3D, Quaternion>();
  for (const object of objects) snapshot.set(object, object.quaternion.clone());
  return snapshot;
}

function snapshotPosOf(objects: readonly Object3D[]): Map<Object3D, Vector3> {
  const snapshot = new Map<Object3D, Vector3>();
  for (const object of objects) snapshot.set(object, object.position.clone());
  return snapshot;
}

/** Translation offset at `timeSeconds`, interpolated like deltaQuatAt. */
function deltaPosAt(values: readonly number[], frames: number, fps: number, timeSeconds: number): Vector3 {
  const clamped = Math.min(Math.max(timeSeconds, 0), (frames - 1) / fps);
  const pos = clamped * fps;
  const index = Math.floor(pos);
  const frac = pos - index;
  const a = index * 3;
  const b = Math.min(index + 1, frames - 1) * 3;
  return new Vector3(
    (values[a] as number) + ((values[b] as number) - (values[a] as number)) * frac,
    (values[a + 1] as number) + ((values[b + 1] as number) - (values[a + 1] as number)) * frac,
    (values[a + 2] as number) + ((values[b + 2] as number) - (values[a + 2] as number)) * frac,
  );
}

/** Position analogue of frameBaseOf: reuse last step's writer position when nothing but us touched the bone. */
function frameBasePosOf(state: PlayerState, object: Object3D): Vector3 {
  const written = state.lastWrittenPos.get(object);
  if (written !== undefined && object.position.distanceToSquared(written) <= 1e-12) {
    return (state.lastBasePos.get(object) ?? object.position).clone();
  }
  return object.position.clone();
}

function writePos(state: PlayerState, object: Object3D, desired: Vector3, base: Vector3): void {
  object.position.copy(desired);
  state.lastWrittenPos.set(object, object.position.clone());
  state.lastBasePos.set(object, base.clone());
}

/**
 * The pose the other writers produced for this bone THIS frame. If no writer
 * touched the bone since our last write (its quaternion still equals what we
 * wrote), the clip delta must not compose onto our own output frame after
 * frame — reuse the base captured last step instead.
 */
function frameBaseOf(state: PlayerState, object: Object3D): Quaternion {
  const written = state.lastWritten.get(object);
  if (written !== undefined && Math.abs(object.quaternion.dot(written)) > 1 - 1e-12) {
    return (state.lastBase.get(object) ?? object.quaternion).clone();
  }
  return object.quaternion.clone();
}

/** Write `desired`, slew-limited to MAX_STEP_DEG_PER_SECOND * deltaSeconds from what was last displayed. */
function writeLimited(state: PlayerState, object: Object3D, desired: Quaternion, deltaSeconds: number): void {
  const previous = state.lastWritten.get(object);
  let value = desired;
  if (previous !== undefined) {
    const maxStepDeg = MAX_STEP_DEG_PER_SECOND * Math.max(0, deltaSeconds);
    const angle = angleDegBetween(previous, desired);
    if (angle > maxStepDeg) value = previous.clone().slerp(desired, maxStepDeg / angle);
  }
  object.quaternion.copy(value);
  state.lastWritten.set(object, object.quaternion.clone());
}

function claimNames(state: PlayerState): string[] {
  const names: string[] = [];
  const add = (name: string): void => {
    if (name.length > 0 && !names.includes(name)) names.push(name);
  };
  for (const bone of state.bones) for (const name of bone.names) add(name);
  for (const orphan of state.orphans) if (!orphan.done) for (const name of orphan.names) add(name);
  return names;
}

/**
 * Hand one checked clip to the player for `actorId`. Synchronous: the return
 * says whether it started ("playing") or was refused with a recorded reason.
 */
export function enqueueActorMovement(input: EnqueueActorMovementInput): EnqueueActorMovementResult {
  const movementId = input.movementId ?? null;
  if (input.generation !== undefined && currentGeneration !== undefined && input.generation !== currentGeneration) {
    return refuse(input, "case_changed");
  }
  if (input.generation !== undefined && currentGeneration === undefined) {
    currentGeneration = input.generation;
  }
  const root = rootsByActorId.get(input.actorId);
  if (root === undefined) return refuse(input, "wrong_actor");
  const { clip } = input;
  const trackBones = Object.keys(clip.tracks);
  const translationBones = clip.translations !== undefined ? Object.keys(clip.translations) : [];
  const flatOk = (values: readonly number[] | undefined): boolean =>
    Array.isArray(values) && values.length === clip.frames * 3 &&
    values.every((value) => typeof value === "number" && Number.isFinite(value));
  const boundedOk = (values: readonly number[]): boolean => {
    for (let f = 0; f < clip.frames; f += 1) {
      const norm = Math.hypot(values[f * 3] as number, values[f * 3 + 1] as number, values[f * 3 + 2] as number);
      if (norm > MAX_TRANSLATION_M + 1e-9) return false;
    }
    return true;
  };
  const shapeOk =
    Number.isInteger(clip.frames) && clip.frames >= 2 &&
    typeof clip.fps === "number" && clip.fps > 0 &&
    trackBones.length > 0 &&
    trackBones.every((bone) => flatOk(clip.tracks[bone] as readonly number[])) &&
    translationBones.every((bone) => {
      const values = (clip.translations as Readonly<Record<string, readonly number[]>>)[bone] as readonly number[];
      return flatOk(values) && boundedOk(values);
    });
  if (!shapeOk) return refuse(input, "invalid_clip");

  const jointNames = collectJointNames(root);
  const bones: ResolvedBone[] = [];
  for (const bone of [...trackBones, ...translationBones.filter((name) => !trackBones.includes(name))]) {
    const sanitised = sanitiseBoneName(bone);
    const resolved = resolvePoseBone(sanitised, jointNames) ?? (jointNames.has(sanitised) ? sanitised : null);
    // One skeleton bone is presented once per skinned mesh by the rig index
    // (measured: 25 references to the same "head" bone) -- write it once.
    const objects = resolved === null ? [] : [...new Set(findBonesBySanitisedName(root, resolved))];
    if (objects.length === 0) return refuse(input, `unknown_bone:${bone}`);
    bones.push({
      values: (clip.tracks[bone] as readonly number[] | undefined) ?? null,
      translationValues:
        clip.translations !== undefined ? ((clip.translations[bone] as readonly number[] | undefined) ?? null) : null,
      objects,
      names: objects.map((object) => object.name),
    });
  }

  const previous = states.get(input.actorId);
  if (previous !== undefined) {
    emit({ actorId: previous.actorId, movementId: previous.movementId, playback: "replaced" });
    releaseOwnedChains(previous.root, OWNER_ID);
  }
  const newObjects = new Set(bones.flatMap((bone) => bone.objects));
  const orphans: OrphanBones[] = [];
  if (previous !== undefined) {
    const orphanObjects = previous.bones
      .flatMap((bone) => bone.objects)
      .filter((object) => !newObjects.has(object));
    const previousPosObjects = new Set(
      previous.bones.filter((bone) => bone.translationValues !== null).flatMap((bone) => bone.objects),
    );
    if (orphanObjects.length > 0) {
      orphans.push({
        objects: orphanObjects,
        start: snapshotOf(orphanObjects),
        startPos: snapshotPosOf(orphanObjects),
        posObjects: new Set(orphanObjects.filter((object) => previousPosObjects.has(object))),
        names: orphanObjects.map((object) => object.name),
        done: false,
      });
    }
  }
  const translatedObjects = bones
    .filter((bone) => bone.translationValues !== null)
    .flatMap((bone) => bone.objects);
  const posFadeOut: Array<{ object: Object3D; startPos: Vector3 }> = [];
  if (previous !== undefined) {
    // Everything the previous state still held off its base, including what
    // it was itself fading back from the clip before.
    const stillTranslated = new Set(translatedObjects);
    for (const object of previous.lastBasePos.keys()) {
      if (!stillTranslated.has(object)) posFadeOut.push({ object, startPos: object.position.clone() });
    }
  }
  const startQuats = snapshotOf(bones.flatMap((bone) => bone.objects));
  const startPos = snapshotPosOf(translatedObjects);
  // Seed lastWritten with the displayed pose so the slew limiter and the
  // frame-base check both see "what is on screen now" from the first step.
  const seededWritten = new Map<Object3D, Quaternion>();
  for (const [object, quat] of startQuats) seededWritten.set(object, quat.clone());
  for (const orphan of orphans) for (const [object, quat] of orphan.start) seededWritten.set(object, quat.clone());
  const seededWrittenPos = new Map<Object3D, Vector3>();
  for (const [object, pos] of startPos) seededWrittenPos.set(object, pos.clone());
  for (const orphan of orphans) for (const [object, pos] of orphan.startPos) seededWrittenPos.set(object, pos.clone());
  for (const entry of posFadeOut) seededWrittenPos.set(entry.object, entry.startPos.clone());
  states.set(input.actorId, {
    actorId: input.actorId,
    movementId,
    root,
    bones,
    orphans,
    fps: clip.fps,
    frames: clip.frames,
    durationSeconds: clip.frames / clip.fps,
    phase: "in",
    elapsedSeconds: 0,
    fadeElapsedSeconds: 0,
    fadeSeconds: 0,
    startQuats,
    startPos,
    outQuats: new Map(),
    outPos: new Map(),
    outFadeSeconds: 0,
    lastWritten: seededWritten,
    // The displayed pose includes the replaced clip's offset, so its bases
    // carry over: without them an inhaled chest would become the new rest.
    lastBase: new Map(previous?.lastBase),
    lastWrittenPos: seededWrittenPos,
    lastBasePos: new Map(previous?.lastBasePos),
    posFadeOut,
    appliedOnce: false,
  });
  emit({ actorId: input.actorId, movementId, playback: "playing" });
  return { playback: "playing" };
}

function beginFadeOut(state: PlayerState): void {
  state.phase = "out";
  state.fadeElapsedSeconds = 0;
  state.outQuats = new Map(state.lastWritten);
  state.outPos = new Map(state.lastWrittenPos);
  for (const bone of state.bones) {
    for (const object of bone.objects) {
      if (!state.outQuats.has(object)) state.outQuats.set(object, object.quaternion.clone());
      if (bone.translationValues !== null && !state.outPos.has(object)) {
        state.outPos.set(object, object.position.clone());
      }
    }
  }
  let maxAngle = 0;
  for (const bone of state.bones) {
    for (const object of bone.objects) {
      const from = state.outQuats.get(object) as Quaternion;
      maxAngle = Math.max(maxAngle, angleDegBetween(from, frameBaseOf(state, object)));
    }
  }
  state.outFadeSeconds = fadeSecondsFor(maxAngle);
}

function finishState(state: PlayerState): void {
  releaseOwnedChains(state.root, OWNER_ID);
  states.delete(state.actorId);
  emit({ actorId: state.actorId, movementId: state.movementId, playback: "finished" });
}

function writeOrphans(state: PlayerState, u: number, deltaSeconds: number): void {
  for (const orphan of state.orphans) {
    if (orphan.done) continue;
    for (const object of orphan.objects) {
      const start = orphan.start.get(object) as Quaternion;
      const base = frameBaseOf(state, object);
      writeLimited(state, object, start.clone().slerp(base, u), deltaSeconds);
      state.lastBase.set(object, base);
      if (orphan.posObjects.has(object)) {
        const startPos = orphan.startPos.get(object) as Vector3;
        const basePos = frameBasePosOf(state, object);
        writePos(state, object, u >= 1 ? basePos : startPos.clone().lerp(basePos, u), basePos);
      }
    }
    if (u >= 1) orphan.done = true;
  }
}

/**
 * One loop step for one slot. `walking` is the loop's own locomotion read for
 * this slot this frame. Registers the slot's root for later enqueues.
 */
export function stepActorMovementPlayer(
  root: Object3D,
  actorId: string,
  deltaSeconds: number,
  walking: boolean,
): void {
  rootsByActorId.set(actorId, root);
  const state = states.get(actorId);
  if (state === undefined) return;
  if (state.root !== root) {
    releaseOwnedChains(state.root, OWNER_ID);
    states.delete(actorId);
    emit({ actorId, movementId: state.movementId, playback: "refused", reason: "case_changed" });
    return;
  }
  if (walking) {
    if (!state.appliedOnce) {
      // A replaced breath may have left bones off their rest position, and
      // no other writer restores positions.
      for (const [object, base] of state.lastBasePos) object.position.copy(base);
      releaseOwnedChains(root, OWNER_ID);
      states.delete(actorId);
      emit({ actorId, movementId: state.movementId, playback: "refused", reason: "walking" });
      return;
    }
    if (state.phase !== "out") beginFadeOut(state);
  }

  const clipTarget = (bone: ResolvedBone, base: Quaternion): Quaternion =>
    base.clone().multiply(deltaQuatAt(bone.values as readonly number[], state.frames, state.fps, state.elapsedSeconds));

  // PHY14 translation writes: only bones carrying a translation track
  // have their position touched; the offset rides the same fade as the
  // rotations (in: from the enqueue snapshot, main: full offset,
  // out: back to this frame's writer position).
  const writeTranslationIn = (bone: ResolvedBone, obj: Object3D, fadeU: number): void => {
    if (bone.translationValues === null) return;
    const basePos = frameBasePosOf(state, obj);
    const target = basePos.clone().add(deltaPosAt(bone.translationValues, state.frames, state.fps, state.elapsedSeconds));
    const startPos = state.startPos.get(obj) as Vector3;
    writePos(state, obj, startPos.clone().lerp(target, fadeU), basePos);
  };
  const writeTranslationMain = (bone: ResolvedBone, obj: Object3D): void => {
    if (bone.translationValues === null) return;
    const basePos = frameBasePosOf(state, obj);
    writePos(
      state,
      obj,
      basePos.clone().add(deltaPosAt(bone.translationValues, state.frames, state.fps, state.elapsedSeconds)),
      basePos,
    );
  };
  const writeTranslationOut = (bone: ResolvedBone, obj: Object3D, fadeU: number): void => {
    if (bone.translationValues === null) return;
    const basePos = frameBasePosOf(state, obj);
    const from = (state.outPos.get(obj) ?? obj.position.clone()) as Vector3;
    writePos(state, obj, fadeU >= 1 ? basePos : from.clone().lerp(basePos, fadeU), basePos);
  };
  const writePosFadeOut = (fadeU: number): void => {
    for (const entry of state.posFadeOut) {
      const basePos = frameBasePosOf(state, entry.object);
      writePos(state, entry.object, fadeU >= 1 ? basePos : entry.startPos.clone().lerp(basePos, fadeU), basePos);
    }
  };

  if (state.phase === "in") {
    if (state.fadeSeconds === 0) {
      let maxAngle = 0;
      for (const bone of state.bones) {
        if (bone.values === null) continue;
        for (const object of bone.objects) {
          const target0 = clipTarget(bone, frameBaseOf(state, object));
          const start = state.startQuats.get(object) as Quaternion;
          maxAngle = Math.max(maxAngle, angleDegBetween(start, target0));
        }
      }
      state.fadeSeconds = fadeSecondsFor(maxAngle);
    }
    state.elapsedSeconds += deltaSeconds;
    state.fadeElapsedSeconds += deltaSeconds;
    const u = smoothstep01(state.fadeElapsedSeconds / state.fadeSeconds);
    for (const bone of state.bones) {
      for (const object of bone.objects) {
        if (bone.values !== null) {
          const base = frameBaseOf(state, object);
          state.lastBase.set(object, base);
          const target = clipTarget(bone, base);
          const start = state.startQuats.get(object) as Quaternion;
          writeLimited(state, object, start.clone().slerp(target, u), deltaSeconds);
        }
        writeTranslationIn(bone, object, u);
      }
    }
    writePosFadeOut(u);
    writeOrphans(state, u, deltaSeconds);
    state.appliedOnce = true;
    declareOwnedChains(root, OWNER_ID, claimNames(state), undefined, undefined, 1);
    if (u >= 1) {
      state.phase = "main";
      state.fadeElapsedSeconds = 0;
    }
    return;
  }

  if (state.phase === "main") {
    state.elapsedSeconds += deltaSeconds;
    if (state.elapsedSeconds >= state.durationSeconds) {
      beginFadeOut(state);
      // Transition frame writes the snapshot itself (u = 0): no jump.
      for (const bone of state.bones) {
        for (const object of bone.objects) {
          if (bone.values !== null) {
            writeLimited(state, object, state.outQuats.get(object) as Quaternion, deltaSeconds);
          }
          if (bone.translationValues !== null && state.outPos.has(object)) {
            const pos = state.outPos.get(object) as Vector3;
            writePos(state, object, pos, frameBasePosOf(state, object));
          }
        }
      }
      state.appliedOnce = true;
      declareOwnedChains(root, OWNER_ID, claimNames(state), undefined, undefined, 1);
      return;
    }
    for (const bone of state.bones) {
      for (const object of bone.objects) {
        if (bone.values !== null) {
          const base = frameBaseOf(state, object);
          state.lastBase.set(object, base);
          writeLimited(state, object, clipTarget(bone, base), deltaSeconds);
        }
        writeTranslationMain(bone, object);
      }
    }
    writePosFadeOut(1);
    writeOrphans(state, 1, deltaSeconds);
    state.appliedOnce = true;
    declareOwnedChains(root, OWNER_ID, claimNames(state), undefined, undefined, 1);
    return;
  }

  // phase "out": back to this frame's writer pose, then finished. The slew
  // limiter may need extra frames past u = 1 to close a large angle; the
  // movement finishes only once the displayed pose reaches the frame base.
  state.fadeElapsedSeconds += deltaSeconds;
  const u = smoothstep01(state.fadeElapsedSeconds / state.outFadeSeconds);
  let reachedBase = true;
  for (const bone of state.bones) {
    for (const object of bone.objects) {
      if (bone.values !== null) {
        const base = frameBaseOf(state, object);
        state.lastBase.set(object, base);
        const from = state.outQuats.get(object) as Quaternion;
        // At u = 1 write the base itself: slerp's near-parallel lerp path can
        // leave ~1e-4 deg of float error, which a strict reach tolerance would
        // never accept (measured stuck in "out" on head clips ending at rest).
        const desired = u >= 1 ? base : from.clone().slerp(base, u);
        writeLimited(state, object, desired, deltaSeconds);
        if (angleDegBetween(object.quaternion, base) > 1e-3) reachedBase = false;
      }
      writeTranslationOut(bone, object, u);
    }
  }
  writePosFadeOut(1);
  writeOrphans(state, 1, deltaSeconds);
  state.appliedOnce = true;
  if (u >= 1 && reachedBase) {
    finishState(state);
    return;
  }
  declareOwnedChains(root, OWNER_ID, claimNames(state), undefined, undefined, 1);
}
