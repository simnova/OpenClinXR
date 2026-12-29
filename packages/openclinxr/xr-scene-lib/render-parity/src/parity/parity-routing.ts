/** Parity-spec routing for the lab dispatcher (split from parity-lab-entry.ts). */

import type { ParityRigOverride, ParitySpecExtension } from "./parity-types.js";

/**
 * Spec surface the dispatcher reads: the lab spec plus the parity-only keys.
 * The parity-only keys are exactly the ones ParitySpecExtension declares
 * (cameraOverride, calib, masks, parity, strandHair, swatchCard) plus rigOverride.hdri (the HDRI world
 * lives on ParityRigOverride, not the pinned product RigOverride). Keys the
 * origin/main lab already reads (hideHair, focus, portrait, view, ...) do NOT
 * route.
 */
export type EntrySpec = Partial<ParitySpecExtension> & {
  rigOverride?: ParityRigOverride;
} & Record<string, unknown>;

/** True when the spec carries any parity-only key (mirrors resolveParityScene). */
export function isParitySpec(spec: EntrySpec): boolean {
  return (
    spec.parity != null ||
    spec.cameraOverride != null ||
    spec.calib != null ||
    spec.masks === true ||
    spec.strandHair === true ||
    spec.swatchCard != null ||
    spec.advancedHair != null ||
    spec.rigOverride?.hdri != null
  );
}

/** One boot target: receives the IDENTICAL spec object the dispatcher was given. */
export type LabBootTarget = (spec: EntrySpec) => void;

/** Route a parsed spec to exactly one boot target (identity-preserving). */
export function dispatchLabBoot(
  spec: EntrySpec,
  targets: { lab: LabBootTarget; parity: LabBootTarget },
): void {
  if (isParitySpec(spec)) {
    targets.parity(spec);
  } else {
    targets.lab(spec);
  }
}
