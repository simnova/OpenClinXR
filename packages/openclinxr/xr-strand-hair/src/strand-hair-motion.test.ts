import { Matrix4 } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StrandHairData } from "@openclinxr/xr-strand-hair";
import { createStrandHairMotion } from "@openclinxr/xr-strand-hair";

/** The fields of a posted step this fake worker observes; `StrandHairStep` is
 * internal to the motion module (no outside production consumer), so the test
 * shapes its fake structurally instead of importing the type. */
type FakeStep = { dt: number; reset: boolean; out: Float32Array };

const data = {
  guideCount: 1, pointsPerGuide: 2, frizz: 0, skull: null,
  guides: new Float32Array([0, 0.1, 0, 0, 0, 0.05, 0, 1]),
} as unknown as StrandHairData;

class SlowWorker {
  static last: SlowWorker;
  steps: FakeStep[] = [];
  onmessage: ((event: { data: Float32Array }) => void) | null = null;
  terminate = vi.fn();
  constructor() { SlowWorker.last = this; }
  postMessage(message: { step?: FakeStep }): void { if (message.step) this.steps.push(message.step); }
  reply(): void { this.onmessage?.({ data: (this.steps.at(-1) as FakeStep).out }); }
}

describe("createStrandHairMotion", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("has one step under way at a time and passes on the time it skipped", () => {
    vi.stubGlobal("Worker", SlowWorker);
    const publish = vi.fn();
    const motion = createStrandHairMotion(data, publish);
    const head = new Matrix4();
    motion.step(head, 0.01, 0.01, false, true, 60);
    motion.step(head, 0.01, 0.02, false, false, 60);
    motion.step(head, 0.01, 0.03, false, false, 60);
    const worker = SlowWorker.last;
    expect(worker.steps.map((s) => [s.dt, s.reset])).toEqual([[0.01, true]]);
    worker.reply();
    expect(publish).toHaveBeenCalledTimes(1);
    motion.step(head, 0.01, 0.04, false, false, 60);
    expect(worker.steps[1]?.dt).toBeCloseTo(0.03);
    motion.dispose();
    expect(worker.terminate).toHaveBeenCalled();
  });

  it("drops a reply from before a restart and still restarts", () => {
    vi.stubGlobal("Worker", SlowWorker);
    const publish = vi.fn();
    const motion = createStrandHairMotion(data, publish);
    const head = new Matrix4();
    motion.step(head, 0.01, 0.01, false, true, 60);
    motion.step(head, 0.01, 1, false, true, 60);
    const worker = SlowWorker.last;
    worker.reply();
    expect(publish).not.toHaveBeenCalled();
    motion.step(head, 0.01, 1.01, false, false, 60);
    expect(worker.steps[1]?.reset).toBe(true);
    worker.reply();
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("steps in place where there are no workers", () => {
    vi.stubGlobal("Worker", undefined);
    const publish = vi.fn();
    createStrandHairMotion(data, publish).step(new Matrix4(), 0.01, 0.01, false, true, 60);
    expect(Array.from(publish.mock.calls[0]?.[0] as Float32Array).slice(0, 3)).toEqual([0, expect.closeTo(0.1), 0]);
  });

  it("takes the worker path without the deterministic-capture flag, Worker defined", () => {
    vi.stubGlobal("Worker", SlowWorker);
    vi.stubGlobal("location", { search: "" });
    const publish = vi.fn();
    const motion = createStrandHairMotion(data, publish);
    motion.step(new Matrix4(), 0.01, 0.01, false, true, 60);
    // Worker path: nothing publishes synchronously; the step is with the worker.
    expect(publish).not.toHaveBeenCalled();
    expect(SlowWorker.last.steps).toHaveLength(1);
    motion.dispose();
  });

  it("counts guard resets from the in-place sim (H9)", () => {
    vi.stubGlobal("Worker", undefined);
    const publish = vi.fn();
    const motion = createStrandHairMotion(data, publish);
    // A 1.078 m radius capsule on the guide axis (recorded H9 fan scale):
    // the single free point is teleported ~1 m from its root, past 1.5x its
    // 0.05 m rest arc, so the sim guard must reset and count it.
    const capsules = new Float32Array([0, -1, 0, 0, 1, 0, 1.078]);
    const head = new Matrix4();
    motion.step(head, 1 / 60, 1 / 60, false, true, 90, capsules);
    expect(motion.guardResetCount()).toBeGreaterThan(0);
    const published = publish.mock.calls.at(-1)?.[0] as Float32Array;
    expect(Array.from(published).every(Number.isFinite)).toBe(true);
    const rootDist = Math.hypot(published[4]! - published[0]!, published[5]! - published[1]!, published[6]! - published[2]!);
    expect(rootDist).toBeLessThanOrEqual(1.5 * 0.05 + 1e-6);
    motion.dispose();
  });

  it("carries the guard count back from worker replies (H9)", () => {
    vi.stubGlobal("Worker", SlowWorker);
    vi.stubGlobal("location", { search: "" });
    const publish = vi.fn();
    const motion = createStrandHairMotion(data, publish);
    const head = new Matrix4();
    motion.step(head, 0.01, 0.01, false, true, 60);
    const worker = SlowWorker.last;
    const out = new Float32Array(data.guideCount * data.pointsPerGuide * 4);
    worker.onmessage?.({ data: { out, guardResets: 3 } } as never);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(motion.guardResetCount()).toBe(3);
    motion.dispose();
  });

  it("steps synchronously under the deterministic-capture flag even with Worker defined", () => {
    const instances: SlowWorker[] = [];
    class CountingWorker extends SlowWorker {
      constructor() {
        super();
        instances.push(this);
      }
    }
    vi.stubGlobal("Worker", CountingWorker);
    vi.stubGlobal("location", { search: "?openclinxrDeterministicCapture=1" });
    const publish = vi.fn();
    const motion = createStrandHairMotion(data, publish);
    motion.step(new Matrix4(), 0.01, 0.01, false, true, 60);
    // Synchronous path: no worker constructed, publish fires inside step().
    expect(instances).toHaveLength(0);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(Array.from(publish.mock.calls[0]?.[0] as Float32Array).slice(0, 3)).toEqual([0, expect.closeTo(0.1), 0]);
    motion.dispose();
  });
});
