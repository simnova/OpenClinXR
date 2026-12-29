import { describe, expect, it, vi } from "vitest";
import {
  createFixedClockFrameState,
  stepFixedClockFrame,
} from "@openclinxr/xr-humanoid-animation/fixed-timestep-clock";

/**
 * Fixed-timestep actor-simulation clock, through the public entrypoint.
 *
 * The accumulator yields identical substep totals for frame schedules covering
 * the same wall time; interpolation between a frame's entry/exit sim states is
 * continuous (no reversal, bounded second difference). Driven through
 * `stepFixedClockFrame` (the published frame function): a counting simulate
 * records substeps per frame, and a walking slot's rendered position records
 * the interpolated output.
 */

vi.stubGlobal("window", {});

const FIXED_SUBSTEP_SECONDS = 1 / 60;
const MAX_SUBSTEPS_PER_FRAME = 4;

function stepAll(dts: ReadonlyArray<number>): { total: number; rendered: number[]; counts: number[] } {
  const state = createFixedClockFrameState();
  const slotPos = { x: 0, z: 0 };
  const slotRot = { y: 0 };
  const slot = { position: slotPos, rotation: slotRot };
  let total = 0;
  const rendered: number[] = [];
  const counts: number[] = [];
  let sim = 0;
  for (const dt of dts) {
    let count = 0;
    stepFixedClockFrame(state, {
      frameDtSeconds: dt,
      nowMs: 0,
      deterministic: false,
      walkingSlot: slot,
      simulate: () => {
        count += 1;
        sim += 1;
        slotPos.x = sim;
      },
    });
    counts.push(count);
    total += count;
    rendered.push(slotPos.x);
  }
  return { total, rendered, counts };
}

function substepsForSchedule(dts: ReadonlyArray<number>): number {
  return stepAll(dts).total;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}


describe("fixed-timestep clock", () => {
  it("yields identical substep totals for schedules covering the same wall time", () => {
    const uniform60 = Array.from({ length: 60 }, () => 1 / 60);
    const uniform30 = Array.from({ length: 30 }, () => 1 / 30);
    const uniform90 = Array.from({ length: 90 }, () => 1 / 90);
    const draw = mulberry32(20261012);
    const jittered: number[] = [];
    let covered = 0;
    while (covered < 1) {
      const dt = 1 / 90 + draw() * (1 / 45 - 1 / 90);
      jittered.push(dt);
      covered += dt;
    }
    expect(substepsForSchedule(uniform60)).toBe(60);
    expect(substepsForSchedule(uniform30)).toBe(60);
    expect(substepsForSchedule(uniform90)).toBe(60);
    // Jitter covers >= 1 s of wall time, so it simulates at least the 60 whole
    // substeps the uniform schedules agree on; the partial tail stays queued.
    expect(substepsForSchedule(jittered)).toBeGreaterThanOrEqual(60);
    expect(stepAll(uniform60).total).toBe(stepAll(uniform30).total);
  });

  it("is deterministic: the same schedule replays the same per-frame sequence", () => {
    const draw = mulberry32(7);
    const schedule = Array.from({ length: 200 }, () => 1 / 90 + draw() * (1 / 45 - 1 / 90));
    const first = stepAll(schedule);
    const second = stepAll(schedule);
    expect(second.total).toBe(first.total);
    expect(second.rendered).toEqual(first.rendered);
  });

  it("clamps frame dt and caps substeps per frame", () => {
    expect(stepAll([1]).total).toBe(3);
    expect(stepAll([-0.5]).total).toBe(0);
    // The 0.05 clamp admits at most 3 whole substeps in one frame.
    expect(stepAll([10]).total).toBe(3);
    // Fuzz: no dt sequence ever exceeds the stated per-frame cap.
    const draw = mulberry32(99);
    const fuzz = Array.from({ length: 1000 }, () => draw() * 0.2);
    for (const count of stepAll(fuzz).counts) {
      expect(count).toBeLessThanOrEqual(MAX_SUBSTEPS_PER_FRAME);
    }
  });

  it("renders the current sim state on exact consumes (capture-clock thin case)", () => {
    const state = createFixedClockFrameState();
    const slotPos = { x: 0, z: 0 };
    const slot = { position: slotPos, rotation: { y: 0 } };
    let sim = 0;
    for (let frame = 0; frame < 10; frame += 1) {
      let count = 0;
      stepFixedClockFrame(state, {
        frameDtSeconds: FIXED_SUBSTEP_SECONDS,
        nowMs: frame * (1000 / 60),
        deterministic: true,
        walkingSlot: slot,
        simulate: () => {
          count += 1;
          sim += 1;
          slotPos.x = sim;
        },
      });
      expect(count).toBe(1);
      expect(slotPos.x).toBe(sim);
    }
  });

  it("interpolation across display frames never reverses and stays smooth", () => {
    // Monotone sim (11 mm/substep walk advance) stepped under a jittered
    // display schedule; rendered = the slot position the frame function writes.
    const draw = mulberry32(20261012);
    const schedule = Array.from({ length: 240 }, () => 1 / 90 + draw() * (1 / 45 - 1 / 90));
    const state = createFixedClockFrameState();
    const slotPos = { x: 0, z: 0 };
    const slot = { position: slotPos, rotation: { y: 0 } };
    const advance = 0.011;
    const rendered: number[] = [];
    for (const dt of schedule) {
      stepFixedClockFrame(state, {
        frameDtSeconds: dt,
        nowMs: 0,
        deterministic: false,
        walkingSlot: slot,
        simulate: () => {
          slotPos.x += advance;
        },
      });
      rendered.push(slotPos.x);
    }
    for (let k = 1; k < rendered.length; k += 1) {
      expect(rendered[k]! - rendered[k - 1]!).toBeGreaterThanOrEqual(-1e-9);
    }
    let maxSecond = 0;
    for (let k = 1; k + 1 < rendered.length; k += 1) {
      const second = Math.abs(rendered[k + 1]! - 2 * rendered[k]! + rendered[k - 1]!);
      if (second > maxSecond) maxSecond = second;
    }
    // Rendered increments stay within one frame's sim advance (at most two
    // substeps at the 1/45 s schedule top), so the second difference stays
    // within twice that single-frame step.
    expect(maxSecond).toBeLessThanOrEqual(4 * advance + 1e-9);
  });

});
