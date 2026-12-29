/** Strand-sim frame dt (split from attach-strand-hair.ts). */


/**
 * Frame dt for the strand sim. Normal rendering: the raw wall dt clamped to
 * 0.1 s. Deterministic capture: quantised to whole 1/60 units (capped at
 * 6 units = 0.1 s) — the sim substep count is a rounding of dt, so float
 * dust in the accumulated virtual clock must not flip it.
 */
export function strandHairDtSeconds(elapsedMs: number, deterministicCapture: boolean): number {
  let dt = Math.min(elapsedMs / 1000, 0.1);
  if (deterministicCapture) {
    const units = Math.round(elapsedMs * 60 / 1000);
    dt = Math.min(Math.max(units, 0), 6) / 60;
  }
  return dt;
}
