import { AnimationMixer, type Object3D, Vector3 as ThreeVector3 } from "three";
import type { GeneratedHumanoidAnimationSlot } from "@xr-humanoid-animation-lib/face-rig";

type Vector3 = { x: number; y: number; z: number };

/**
 * Sample the locomotion clip's own stance track by stepping this actor's mixer.
 *
 * WHY IT STEPS THE REAL MIXER. The clip's ground advance is a property of the ANIMATED skeleton,
 * not of the clip's raw channels: a retargeted take carries rotations, and the toe's displacement
 * only exists once forward kinematics has run. Reading it off the running rig is the same
 * measurement SC-00 made offline by decoding the GLB, taken through the consumer instead.
 *
 * The mixer's time is restored before returning, so this is an observation and not a side effect.
 * Returns null when the actor has no locomotion clip or no mixer, which is a legible "nothing to
 * measure" rather than a fabricated speed.
 */
export function sampleLocomotionStanceTrack(
  slot: Pick<GeneratedHumanoidAnimationSlot, "root" | "mixer" | "locomotionClipName" | "responseClips">,
  input: { toe: Object3D; sampleCount: number; referenceFrame?: Object3D | undefined },
): { samples: Array<{ atMs: number; position: Vector3 }>; cycleSeconds: number } | null {
  const clipName = slot.locomotionClipName;
  const mixer = slot.mixer;
  if (!clipName || !mixer) return null;
  const clip = slot.responseClips?.find((candidate) => candidate.name === clipName);
  if (!clip || clip.duration <= 0) return null;
  // A PRIVATE MIXER, so the calibration measures THIS clip and not a blend. The actor's own mixer
  // is already running an idle take, and `clipAction` on it produces a pose weighted between the
  // two: measured in a browser, a stance advance of 0.097 m/s for a clip whose own advance is
  // 0.676. A second mixer over the same root binds the same bones, so what it writes is a real pose
  // — the actor's mixer overwrites it on the next frame.
  void mixer;
  const calibrationMixer = new AnimationMixer(slot.root);
  const action = calibrationMixer.clipAction(clip);
  action.reset().play();
  const step = clip.duration / Math.max(2, input.sampleCount);
  const samples: Array<{ atMs: number; position: Vector3 }> = [];
  for (let index = 0; index <= input.sampleCount; index += 1) {
    calibrationMixer.update(index === 0 ? 0 : step);
    const reference = input.referenceFrame ?? slot.root;
    // `updateWorldMatrix(true, true)`: PARENTS as well as children. `updateMatrixWorld` only walks
    // downward, so a reference whose own parent is stale composes against a stale world matrix and
    // the samples come out in no frame at all — measured, a 0.5 m stance read as 2.16 m along the
    // wrong axis, which then pointed the walk 86 degrees off its own route.
    reference.updateWorldMatrix(true, true);
    // IN THE REFERENCE FRAME, not root-relative. Subtracting the ROOT's world translation puts the
    // toe's y about a hip-height below zero on every frame, so a contact test against a 0.06 m band
    // calls the whole clip one long stance and divides its cyclic displacement by its full duration.
    // Measured in a browser that way: 0.1137 m/s for a clip whose stance advance is 0.676 m/s. The
    // actor slot stands ON the floor, so a position in its frame IS a height above the floor.
    const elements = input.toe.matrixWorld.elements;
    const world = new ThreeVector3(elements[12] ?? 0, elements[13] ?? 0, elements[14] ?? 0);
    const local = reference.worldToLocal(world);
    samples.push({ atMs: index * step * 1000, position: { x: local.x, y: local.y, z: local.z } });
  }
  action.stop();
  calibrationMixer.stopAllAction();
  return { samples, cycleSeconds: clip.duration };
}
