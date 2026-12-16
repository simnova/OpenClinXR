import { describe, expect, it } from "vitest";
import { strandHairDtSeconds } from "./attach-strand-hair.js";

/**
 * Frame-dt quantisation (extracted from `driveFromScene`, behaviour identical):
 * without the deterministic-capture flag dt is the raw clamped wall dt;
 * with it dt is a whole multiple of 1/60 (capped at 6 units = 0.1 s).
 */
describe("strandHairDtSeconds", () => {
  it("passes the raw clamped wall dt without the flag", () => {
    expect(strandHairDtSeconds(16.666, false)).toBeCloseTo(0.016666, 6);
    expect(strandHairDtSeconds(33.3, false)).toBeCloseTo(0.0333, 6);
    // 33.3 ms is deliberately not a whole 1/60 unit: raw dt must not snap.
    expect(strandHairDtSeconds(33.3, false) * 60).not.toBeCloseTo(Math.round(strandHairDtSeconds(33.3, false) * 60), 6);
    expect(strandHairDtSeconds(250, false)).toBe(0.1);
    expect(strandHairDtSeconds(1000, false)).toBe(0.1);
  });

  it("quantises to whole 1/60 units under the flag", () => {
    expect(strandHairDtSeconds(16.7, true)).toBeCloseTo(1 / 60, 12);
    expect(strandHairDtSeconds(33.3, true)).toBeCloseTo(2 / 60, 12);
    expect(strandHairDtSeconds(50, true)).toBeCloseTo(3 / 60, 12);
    expect(strandHairDtSeconds(8, true)).toBe(0);
    expect(strandHairDtSeconds(250, true)).toBeCloseTo(6 / 60, 12);
    for (const elapsedMs of [0, 8.3, 16.7, 33.3, 50, 100, 250, 1000]) {
      const dt = strandHairDtSeconds(elapsedMs, true);
      expect(dt * 60).toBeCloseTo(Math.round(dt * 60), 9);
    }
  });
});
