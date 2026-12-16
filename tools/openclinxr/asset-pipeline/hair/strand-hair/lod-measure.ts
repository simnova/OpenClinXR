/** Headless projection thresholds and Node CPU cost for every shipped `.cxrhair` groom. */

import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { performance } from "node:perf_hooks";
import { Matrix4 } from "three";
import { distanceForProjectedPx } from "../../../../../packages/openclinxr/xr-scene/src/lod/select-lod-tier.ts";
import { parseStrandHair } from "../../../../../packages/openclinxr/xr-scene/src/strand-hair/strand-hair-file.ts";
import { deriveStrandHairLodProjection } from "../../../../../packages/openclinxr/xr-scene/src/strand-hair/strand-hair-lod.ts";
import { StrandHairSim } from "../../../../../packages/openclinxr/xr-scene/src/strand-hair/strand-hair-sim.ts";

const FOV_RADIANS = 50 * Math.PI / 180;
const FRAMES = 120;
const DT = 1 / 60;

type Groom = {
  name: string;
  data: ReturnType<typeof parseStrandHair>;
  projection: ReturnType<typeof deriveStrandHairLodProjection>;
};

function switchDistance(radius: number, thresholdPx: number, viewportHeightPx: number): number {
  return distanceForProjectedPx(radius, thresholdPx, FOV_RADIANS, viewportHeightPx);
}

function measureTierCpuMs(groom: Groom, tier: number): number {
  const lod = groom.data.lods[tier];
  if (!lod?.physics) return 0;
  const cadence = tier === 0 ? 1 : 2;
  const sim = new StrandHairSim(groom.data, { wind: 0, gravity: lod.gravity });
  const matrix = new Matrix4();
  const output = new Float32Array(groom.data.guideCount * groom.data.pointsPerGuide * 4);
  const uploadBuffer = new Float32Array(output.length);
  let accumulated = 0;
  // Warm the JIT and constraint buffers before the measured display-frame loop.
  for (let frame = 0; frame < 12; frame++) {
    accumulated += DT;
    if ((frame + 1) % cadence === 0) {
      sim.step(matrix, accumulated, frame * DT);
      sim.writeHeadLocal(output);
      uploadBuffer.set(output);
      accumulated = 0;
    }
  }
  const start = performance.now();
  for (let frame = 0; frame < FRAMES; frame++) {
    accumulated += DT;
    if ((frame + 1) % cadence === 0) {
      sim.step(matrix, accumulated, frame * DT);
      sim.writeHeadLocal(output);
      // Node has no WebGL upload. This measured copy is the CPU-side upload-buffer preparation.
      uploadBuffer.set(output);
      accumulated = 0;
    }
  }
  return (performance.now() - start) / FRAMES;
}

async function main(): Promise<void> {
  const directory = join(process.cwd(), "apps/ui-xr/public/generated-humanoids");
  const names = (await readdir(directory)).filter((name) => name.endsWith(".cxrhair")).sort();
  const grooms: Groom[] = [];
  for (const name of names) {
    const bytes = await readFile(join(directory, name));
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const data = parseStrandHair(buffer);
    grooms.push({ name: basename(name), data, projection: deriveStrandHairLodProjection(data) });
  }

  console.log("# Strand-hair projected LOD measurement");
  console.log("vFOV=50deg; distance is bounding-sphere centre to camera; hysteresis-free nominal boundary");
  console.log("\n## Switch distances (m)");
  console.log("| groom | switch | projected diameter px | 1000px viewport | 2000px viewport |");
  console.log("|---|---:|---:|---:|---:|");
  for (const groom of grooms) {
    groom.projection.switchDiameterPx.forEach((threshold, boundary) => {
      console.log(`| ${groom.name} | L${boundary}->L${boundary + 1} | ${threshold.toFixed(2)} | ${switchDistance(groom.projection.boundingRadius, threshold, 1000).toFixed(3)} | ${switchDistance(groom.projection.boundingRadius, threshold, 2000).toFixed(3)} |`);
    });
  }

  console.log("\n## Node CPU ms per display frame");
  console.log("Measured simulation + writeHeadLocal + CPU upload-buffer copy; no WebGL/GPU time. Mid simulated tiers use half-rate accumulated dt; non-physics tiers do no measured per-frame work.");
  console.log("| groom | L0 | L1 | L2 |");
  console.log("|---|---:|---:|---:|");
  for (const groom of grooms) {
    const values = groom.data.lods.map((_lod, tier) => measureTierCpuMs(groom, tier));
    console.log(`| ${groom.name} | ${values.map((value) => value.toFixed(4)).join(" | ")} |`);
  }
}

await main();

