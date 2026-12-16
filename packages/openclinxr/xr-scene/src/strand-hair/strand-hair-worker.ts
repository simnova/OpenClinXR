import { Matrix4 } from "three";
import type { StrandHairData } from "./strand-hair-file.js";
import { runStep, type StrandHairStep } from "./strand-hair-motion.js";
import { StrandHairSim } from "./strand-hair-sim.js";
import { strandHairSimTopology } from "./strand-hair-sim-lod.js";

const port = globalThis as unknown as {
  onmessage: ((event: MessageEvent<{ data?: StrandHairData; step?: StrandHairStep }>) => void) | null;
  postMessage(message: Float32Array, transfer: Transferable[]): void;
};
const head = new Matrix4();
let sim: StrandHairSim | undefined;

port.onmessage = ({ data: { data, step } }) => {
  if (data) sim = new StrandHairSim(data, { wind: 0, ...strandHairSimTopology(data) });
  if (!sim || !step) return;
  runStep(sim, head, step);
  port.postMessage(step.out, [step.out.buffer]);
};
