import {
  sampleHumanoidBlinkSchedule,
  sampleHumanoidGazeBout,
  type HumanoidConversationEyeState,
} from "@xr-humanoid-animation-lib/eye-schedule";
import { describe, expect, it } from "vitest";

function sampleStats(values: readonly number[]): { mean: number; sd: number } {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const sd = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1));
  return { mean, sd };
}

/**
 * Bout durations for one parity (0 = mutual, 1 = away), derived only from the public
 * schedule sample: walk the alternating bouts from t=0 and collect each bout's public
 * `durationMs`. The raw per-index duration derivation stays internal to the package —
 * it is not part of the public interface and no production consumer uses it directly.
 */
function gazeBoutDurations(state: HumanoidConversationEyeState, parity: number, count: number): number[] {
  const values: number[] = [];
  let elapsedMs = 0;
  for (let boutIndex = 0; values.length < count; boutIndex += 1) {
    const sample = sampleHumanoidGazeBout(elapsedMs, state);
    // At a bout start (plus the same epsilon the sequence test uses) the public
    // sample must report the bout being walked; a mismatch fails here, not in stats.
    expect(sample.boutIndex).toBe(boutIndex);
    expect(sample.kind).toBe(boutIndex % 2 === 0 ? "mutual" : "away");
    if (boutIndex % 2 === parity) values.push(sample.durationMs);
    elapsedMs += sample.durationMs + 0.001;
  }
  return values;
}

/**
 * End (cumulative start-to-start) time of blink `blinkIndex`, derived only from the public
 * schedule sample: bracket the sampled `blinkIndex` transition past this blink and
 * binary-search it. `cursorMs` is the previous blink's derived end (0 for the first blink).
 * The raw blink-interval derivation stays internal to the package — it is not part of the
 * public interface and no production consumer uses it directly.
 */
function blinkEndMs(state: HumanoidConversationEyeState, blinkIndex: number, cursorMs: number): number {
  let loMs = cursorMs;
  let stepMs = 1;
  let hiMs = cursorMs + stepMs;
  while (sampleHumanoidBlinkSchedule(hiMs, state).blinkIndex <= blinkIndex) {
    stepMs *= 2;
    hiMs = cursorMs + stepMs;
  }
  for (let iteration = 0; iteration < 200; iteration += 1) {
    const midMs = loMs + (hiMs - loMs) / 2;
    if (midMs === loMs || midMs === hiMs) break;
    if (sampleHumanoidBlinkSchedule(midMs, state).blinkIndex <= blinkIndex) loMs = midMs;
    else hiMs = midMs;
  }
  return loMs;
}

describe("literature-derived conversational eye schedules", () => {
  const gazeRows = [
    { state: "talking" as const, kind: "mutual" as const, meanMs: 3130, sdMs: 3160, parity: 0 },
    { state: "talking" as const, kind: "away" as const, meanMs: 927, sdMs: 800, parity: 1 },
    { state: "listening" as const, kind: "mutual" as const, meanMs: 7920, sdMs: 1570, parity: 0 },
    { state: "listening" as const, kind: "away" as const, meanMs: 433, sdMs: 237, parity: 1 },
  ];

  it.each(gazeRows)("G1: $state $kind duration matches Lee/Badler mean and spread", (row) => {
    const n = 1024;
    const values = gazeBoutDurations(row.state, row.parity, n);
    const { mean, sd } = sampleStats(values);
    const twoStandardErrors = 2 * row.sdMs / Math.sqrt(n);
    expect(Math.abs(mean - row.meanMs)).toBeLessThanOrEqual(twoStandardErrors);
    // COUNTERWEIGHT: substituting a constant at the source mean fails this assertion.
    expect(sd).toBeGreaterThanOrEqual(0.5 * row.sdMs);
  });

  it("G1: listening mutual bouts exceed talking mutual bouts", () => {
    const n = 1024;
    const mean = (state: HumanoidConversationEyeState) =>
      sampleStats(gazeBoutDurations(state, 0, n)).mean;
    expect(mean("listening")).toBeGreaterThan(mean("talking"));
  });

  it("G1: the gaze sequence alternates mutual and away deterministically", () => {
    const sequence = (state: HumanoidConversationEyeState) => {
      const samples: string[] = [];
      let elapsedMs = 0;
      for (let index = 0; index < 8; index += 1) {
        const sample = sampleHumanoidGazeBout(elapsedMs, state);
        samples.push(`${sample.boutIndex}:${sample.kind}:${sample.yaw}:${sample.pitch}`);
        elapsedMs += sample.durationMs + 0.001;
      }
      return samples;
    };
    expect(sequence("talking")).toEqual(sequence("talking"));
    expect(sequence("talking").map((entry) => entry.split(":")[1])).toEqual([
      "mutual", "away", "mutual", "away", "mutual", "away", "mutual", "away",
    ]);
  });

  it.each(["talking", "listening", "rest"] as const)("G2: $state blink rate is within 10%", (state) => {
    const durationMs = 120_000;
    let cursorMs = 0;
    let count = 0;
    while (true) {
      const endMs = blinkEndMs(state, count, cursorMs);
      if (endMs > durationMs) break;
      cursorMs = endMs;
      count += 1;
    }
    const measuredPerMinute = count / (durationMs / 60_000);
    const target = state === "talking" ? 26 : 17.6;
    expect(measuredPerMinute).toBeGreaterThanOrEqual(target * 0.9);
    expect(measuredPerMinute).toBeLessThanOrEqual(target * 1.1);
  });

  it("G2: every blink closes faster than it opens, totals 300 ms, and seals", () => {
    for (const state of ["talking", "listening", "rest"] as const) {
      let cursorMs = 0;
      for (let index = 0; index < 64; index += 1) {
        const intervalMs = blinkEndMs(state, index, cursorMs) - cursorMs;
        const timing = sampleHumanoidBlinkSchedule(cursorMs + intervalMs - 300, state);
        expect(timing.closeDurationMs).toBeLessThan(timing.openDurationMs);
        expect(timing.closeDurationMs + timing.openDurationMs).toBe(300);
        const peak = sampleHumanoidBlinkSchedule(cursorMs + intervalMs - timing.openDurationMs, state);
        expect(peak.closeDurationMs).toBeLessThan(peak.openDurationMs);
        expect(peak.intensity).toBe(1);
        cursorMs += intervalMs;
      }
    }
  });
});
