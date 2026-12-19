/** Runs the guide simulation off the main thread: in stereo streaming, main-thread time is what limits frame rate. */

import type { Matrix4 } from "three";
import type { StrandHairData } from "./strand-hair-file.js";
import { StrandHairSim } from "./strand-hair-sim.js";
import { strandHairSimTopology } from "./strand-hair-sim-lod.js";

export type StrandHairStep = {
  matrix: Float64Array;
  dt: number;
  time: number;
  gravity: boolean;
  reset: boolean;
  /** Fixed solver rate selected by the active LOD tier. */
  substepHz: number;
  /** Body capsules in current head/groom-local space, seven floats each. */
  capsules?: Float32Array;
  /** Receives head-local guide positions; handed back and forth between the threads. */
  out: Float32Array<ArrayBuffer>;
};

export interface StrandHairMotion {
  /** Ask for the next step; `restart` drops all velocity first. */
  step(
    head: Matrix4,
    dt: number,
    time: number,
    gravity: boolean,
    restart: boolean,
    substepHz: number,
    capsules?: Float32Array,
  ): void;
  /** H9: sim guard resets so far (bad points forced a rest-pose reset). */
  guardResetCount(): number;
  dispose(): void;
}

/** One step on whichever thread owns `sim`. */
export function runStep(sim: StrandHairSim, head: Matrix4, step: StrandHairStep): void {
  head.fromArray(step.matrix as unknown as number[]);
  sim.gravity = step.gravity;
  if (step.reset) {
    sim.step(head, 0, step.time);
    sim.reset();
  }
  sim.step(head, step.dt, step.time, step.capsules, step.substepHz);
  sim.writeHeadLocal(step.out);
}

/** `publish` gets every finished set of guide positions, at most one frame late. */
export function createStrandHairMotion(data: StrandHairData, publish: (positions: Float32Array) => void): StrandHairMotion {
  // Deterministic capture (`?openclinxrDeterministicCapture=1`): step on this
  // thread so a render publishes the guides it just simulated. The worker's
  // publish lag makes the sim state at a given frame depend on reply timing.
  const deterministicCapture = typeof globalThis.location !== "undefined"
    && new URLSearchParams(globalThis.location.search).get("openclinxrDeterministicCapture") === "1";
  if (typeof Worker === "undefined" || deterministicCapture) {
    const sim = new StrandHairSim(data, { wind: 0, ...strandHairSimTopology(data) });
    const out = new Float32Array(data.guideCount * data.pointsPerGuide * 4);
    return {
      step(head, dt, time, gravity, restart, substepHz, capsules) {
        const step: StrandHairStep = {
          matrix: new Float64Array(head.elements), dt, time, gravity, reset: restart, substepHz, out,
        };
        if (capsules) step.capsules = capsules;
        runStep(sim, head.clone(), step);
        publish(out);
      },
      guardResetCount() { return sim.guardResetCount; },
      dispose() { /* nothing to stop */ },
    };
  }
  const worker = new Worker(new URL("./strand-hair-worker.js", import.meta.url), { type: "module" });
  worker.postMessage({ data });
  let free: Float32Array<ArrayBuffer> | null = new Float32Array(data.guideCount * data.pointsPerGuide * 4);
  let waited = 0;
  let restartPending = false;
  let stale = false;
  let guardResets = 0;
  worker.onmessage = (event: MessageEvent<unknown>) => {
    const payload = event.data;
    if (payload instanceof Float32Array) {
      free = payload as Float32Array<ArrayBuffer>;
    } else if (payload && typeof payload === "object" && "out" in payload) {
      const reply = payload as { out: Float32Array<ArrayBuffer>; guardResets?: number };
      free = reply.out;
      if (typeof reply.guardResets === "number") guardResets = reply.guardResets;
    } else {
      return;
    }
    if (!stale) publish(free);
    stale = false;
  };
  return {
    step(head, dt, time, gravity, restart, substepHz, capsules) {
      waited += dt;
      if (restart) {
        restartPending = true;
        // A reply still on its way describes the motion before the restart.
        stale = free === null;
      }
      if (!free) return;
      const step: StrandHairStep = {
        matrix: new Float64Array(head.elements), dt: waited, time, gravity,
        reset: restartPending, substepHz, out: free,
      };
      if (capsules) step.capsules = capsules;
      worker.postMessage({ step }, [free.buffer]);
      free = null;
      waited = 0;
      restartPending = false;
    },
    guardResetCount() { return guardResets; },
    dispose() { worker.terminate(); },
  };
}
