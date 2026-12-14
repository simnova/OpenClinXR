/** Runs the guide simulation off the main thread: in stereo streaming, main-thread time is what limits frame rate. */

import type { Matrix4 } from "three";
import type { StrandHairData } from "./strand-hair-file.js";
import { StrandHairSim } from "./strand-hair-sim.js";

export type StrandHairStep = {
  matrix: Float64Array;
  dt: number;
  time: number;
  gravity: boolean;
  reset: boolean;
  /** Receives head-local guide positions; handed back and forth between the threads. */
  out: Float32Array<ArrayBuffer>;
};

export interface StrandHairMotion {
  /** Ask for the next step; `restart` drops all velocity first. */
  step(head: Matrix4, dt: number, time: number, gravity: boolean, restart: boolean): void;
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
  sim.step(head, step.dt, step.time);
  sim.writeHeadLocal(step.out);
}

/** `publish` gets every finished set of guide positions, at most one frame late. */
export function createStrandHairMotion(data: StrandHairData, publish: (positions: Float32Array) => void): StrandHairMotion {
  if (typeof Worker === "undefined") {
    const sim = new StrandHairSim(data, { wind: 0 });
    const out = new Float32Array(data.guideCount * data.pointsPerGuide * 4);
    return {
      step(head, dt, time, gravity, restart) {
        runStep(sim, head.clone(), { matrix: new Float64Array(head.elements), dt, time, gravity, reset: restart, out });
        publish(out);
      },
      dispose() { /* nothing to stop */ },
    };
  }
  const worker = new Worker(new URL("./strand-hair-worker.js", import.meta.url), { type: "module" });
  worker.postMessage({ data });
  let free: Float32Array<ArrayBuffer> | null = new Float32Array(data.guideCount * data.pointsPerGuide * 4);
  let waited = 0;
  let restartPending = false;
  let stale = false;
  worker.onmessage = (event: MessageEvent<Float32Array<ArrayBuffer>>) => {
    free = event.data;
    if (!stale) publish(free);
    stale = false;
  };
  return {
    step(head, dt, time, gravity, restart) {
      waited += dt;
      if (restart) {
        restartPending = true;
        // A reply still on its way describes the motion before the restart.
        stale = free === null;
      }
      if (!free) return;
      const step: StrandHairStep = { matrix: new Float64Array(head.elements), dt: waited, time, gravity, reset: restartPending, out: free };
      worker.postMessage({ step }, [free.buffer]);
      free = null;
      waited = 0;
      restartPending = false;
    },
    dispose() { worker.terminate(); },
  };
}
