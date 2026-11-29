import { type Group, Quaternion, Vector3 } from "three";

export type WalkingBand = "room" | "approach" | "face";
export const walkingThresholds = { approachIn: 1.1, approachOut: 1.3,
  faceIn: .52, faceOut: .68, faceMaxHeightDifference: .65 } as const;
const up = new Vector3(0, 1, 0);

function localEye(pose: XRViewerPose) {
  const value = pose.transform.position;
  return new Vector3(value.x, value.y, value.z);
}
function localFacing(pose: XRViewerPose) {
  const value = pose.transform.orientation;
  const facing = new Vector3(0, 0, -1).applyQuaternion(new Quaternion(value.x, value.y, value.z, value.w));
  facing.y = 0;
  return facing.lengthSq() < .0001 ? new Vector3(0, 0, -1) : facing.normalize();
}

export function placeStandingSpawn(rig: Group, pose: XRViewerPose, target: Vector3, yaw: number) {
  const horizontal = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
  const facing = localFacing(pose);
  const towardActor = horizontal.clone().negate();
  const rotation = Math.atan2(towardActor.x, towardActor.z) - Math.atan2(facing.x, facing.z);
  rig.quaternion.setFromAxisAngle(up, rotation);
  const offset = localEye(pose).applyQuaternion(rig.quaternion);
  rig.position.set(target.x + horizontal.x * 3.048 - offset.x, 0, target.z + horizontal.z * 3.048 - offset.z);
  rig.updateMatrixWorld(true);
}

export function measureViewer(rig: Group, pose: XRViewerPose, target: Vector3) {
  const eye = rig.localToWorld(localEye(pose));
  const heightDifference = Math.abs(eye.y - target.y);
  const horizontal = Math.hypot(eye.x - target.x, eye.z - target.z);
  return { eye: eye.toArray(), horizontal, eyeDistance: eye.distanceTo(target), heightDifference };
}

export function walkingBand(previous: WalkingBand, measurement: ReturnType<typeof measureViewer>): WalkingBand {
  const { horizontal, heightDifference } = measurement;
  const { approachIn, approachOut, faceIn, faceOut, faceMaxHeightDifference } = walkingThresholds;
  if (heightDifference <= faceMaxHeightDifference && horizontal <= (previous === "face" ? faceOut : faceIn)) {
    return "face";
  }
  if (horizontal <= (previous === "room" ? approachIn : approachOut)) return "approach";
  return "room";
}

export function moveWithThumbstick(rig: Group, pose: XRViewerPose, target: Vector3, input: XRInputSource | undefined, seconds: number) {
  const axes = input?.gamepad?.axes;
  if (!axes || axes.length < 4 || seconds <= 0) return;
  const [x, z] = [axes[2]!, axes[3]!];
  if (Math.hypot(x, z) < .22) return;
  const forward = localFacing(pose).applyQuaternion(rig.quaternion);
  const right = forward.clone().cross(up).normalize();
  const change = right.multiplyScalar(x).addScaledVector(forward, -z);
  if (change.lengthSq() > 1) change.normalize();
  change.multiplyScalar(Math.min(seconds, .05) * .65);
  const eye = rig.localToWorld(localEye(pose));
  const ahead = eye.clone().add(change);
  const radius = Math.hypot(ahead.x - target.x, ahead.z - target.z);
  if (radius < .14 || radius > 5) return;
  rig.position.add(change);
  rig.updateMatrixWorld(true);
}

export function snapTurnAtEye(rig: Group, pose: XRViewerPose, angle: number) {
  const eye = rig.localToWorld(localEye(pose));
  const turn = new Quaternion().setFromAxisAngle(up, angle);
  rig.position.sub(eye).applyQuaternion(turn).add(eye);
  rig.quaternion.premultiply(turn);
  rig.updateMatrixWorld(true);
}
