/**
 * Supine overlay composition seam (#171).
 *
 * qFinal = slerp(qRef, qAnimated, w) per owned bone: qRef is the bone's pose at claim
 * time (the present pose, normally the planted lying pose) and w ramps 0->1 over the
 * action's first frames and 1->0 over its last, so the clip's own absolute rotations
 * take over without a jump and hand the bones back exactly as they were. Split from
 * supine-deck-plant.ts to keep that module under the zone budget.
 */
import { type Object3D, Quaternion } from "three";
import { boneIsOwnedOnRoot, ownedChainForBoneOnRoot, ownedReferenceQuaternionOnRoot, type OwnedChain } from "./chain-ownership.js";

export type OwnedBoneRotation = { bone: Object3D; quaternion: { x: number; y: number; z: number; w: number } };

export function captureOwnedBoneRotations(humanoidRoot: Object3D): OwnedBoneRotation[] {
  const captured: OwnedBoneRotation[] = [];
  humanoidRoot.traverse((object) => {
    if (!boneIsOwnedOnRoot(humanoidRoot, object.name)) return;
    captured.push({
      bone: object,
      quaternion: { x: object.quaternion.x, y: object.quaternion.y, z: object.quaternion.z, w: object.quaternion.w },
    });
  });
  return captured;
}

/**
 * Blend weight for a response overlay at the action's current clock: smoothstep in over
 * the first BLEND_RAMP_SECONDS and back out over the last, so the first frame continues
 * from the planted pose and the last returns to it. An action handle without a readable
 * clock (test doubles) blends at full weight, as before.
 */
const BLEND_RAMP_SECONDS = 0.3;

function smoothstep01(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

export function responseOverlayBlendWeight(chain: OwnedChain | undefined): number {
  const action = chain?.action;
  if (!action || typeof action.time !== "number" || typeof action.getClip !== "function") return 1;
  const duration = action.getClip().duration;
  if (!(duration > 0) || !Number.isFinite(duration) || !Number.isFinite(action.time)) return 1;
  const rampIn = smoothstep01(action.time / BLEND_RAMP_SECONDS);
  const rampOut = smoothstep01((duration - action.time) / BLEND_RAMP_SECONDS);
  return Math.min(rampIn, rampOut);
}

export function composeOwnedBoneDeltas(humanoidRoot: Object3D, animated: OwnedBoneRotation[]): void {
  const weightByChain = new Map<OwnedChain, number>();
  for (const entry of animated) {
    if (!boneIsOwnedOnRoot(humanoidRoot, entry.bone.name)) continue;
    const reference = ownedReferenceQuaternionOnRoot(humanoidRoot, entry.bone.name);
    if (!reference) continue;
    const chain = ownedChainForBoneOnRoot(humanoidRoot, entry.bone.name);
    let weight = chain ? weightByChain.get(chain) : undefined;
    if (weight === undefined) {
      weight = responseOverlayBlendWeight(chain);
      if (chain) weightByChain.set(chain, weight);
    }
    const qRef = new Quaternion(reference[0], reference[1], reference[2], reference[3]);
    const qAnimated = new Quaternion(entry.quaternion.x, entry.quaternion.y, entry.quaternion.z, entry.quaternion.w);
    const qFinal = qRef.slerp(qAnimated, weight);
    entry.bone.quaternion.copy(qFinal);
    entry.bone.rotation.setFromQuaternion(entry.bone.quaternion, entry.bone.rotation.order);
  }
}
