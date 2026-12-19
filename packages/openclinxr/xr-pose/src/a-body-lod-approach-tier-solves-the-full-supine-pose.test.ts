/**
 * A body-LOD actor that spawns beyond 3 m loads the approach tier GLB and composes on it, including the
 * supine contact solve. The approach tier keeps the full vertex arrays and drops ~45% of the index
 * references, so a solve that samples only index-referenced rows tilted Robert's head 4-9 degrees off
 * full (browser: 17 degrees, a 19.4% head-crop diff at 2.7 m). These tests pin the solved head/neck
 * world rotations of the approach tier to full's.
 */
import { readdirSync, readFileSync } from "node:fs";
import { buildPatientStretcher } from "@openclinxr/xr-station";
import { Group, Quaternion, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { describe, expect, it } from "vitest";
import { applyAndPlantSupineOnDeck } from "./index.js";
import { measureSupineSupportRegions, type SupineSupportPlane } from "./supine-support-contact.js";

const HUMANOIDS = new URL("../../../../apps/ui-xr/public/generated-humanoids/", import.meta.url);
const STEMS = readdirSync(new URL("lod/", HUMANOIDS), { withFileTypes: true })
  .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
/** Cast stems staged supine on a stretcher in the shipped scenarios. */
const SUPINE_STEMS = ["mpfb-gown-ed-robert-hayes", "mpfb-ob-patient-aisha", "mpfb-peds-patient-child"];
const CHAIN = ["neck01", "neck02", "neck03", "head"] as const;

const preparedGlb = new Map<string, string>();
function preparedJson(relative: string): string {
  const hit = preparedGlb.get(relative);
  if (hit) return hit;
  const bytes = readFileSync(new URL(relative, HUMANOIDS));
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString());
  const binLength = bytes.readUInt32LE(20 + jsonLength);
  json.buffers[0].uri = `data:application/octet-stream;base64,${bytes.subarray(28 + jsonLength, 28 + jsonLength + binLength).toString("base64")}`;
  for (const material of json.materials) {
    delete material.normalTexture; delete material.occlusionTexture; delete material.emissiveTexture;
    delete material.pbrMetallicRoughness?.baseColorTexture;
    delete material.pbrMetallicRoughness?.metallicRoughnessTexture;
  }
  json.images = []; json.textures = [];
  const prepared = JSON.stringify(json);
  preparedGlb.set(relative, prepared);
  return prepared;
}

async function load(relative: string): Promise<Group> {
  const platform = globalThis as unknown as { ProgressEvent?: typeof Event };
  if (!platform.ProgressEvent) platform.ProgressEvent = class extends Event {};
  return (await new GLTFLoader().parseAsync(preparedJson(relative), "")).scene;
}

async function plantedChain(relative: string): Promise<Record<(typeof CHAIN)[number], Quaternion>> {
  const root = await load(relative);
  const bed = buildPatientStretcher({ slotId: "patient", position: { x: 0, y: 0, z: 0 }, trimColor: 0, inclineDegrees: 30 });
  const parent = new Group(); parent.add(bed, root); parent.updateMatrixWorld(true);
  applyAndPlantSupineOnDeck(root, { stretcher: bed, deckTopWorldY: 0.55, deckCenter: { x: 0, z: 0 } });
  root.updateMatrixWorld(true);
  const out = {} as Record<(typeof CHAIN)[number], Quaternion>;
  for (const name of CHAIN) out[name] = root.getObjectByName(name)!.getWorldQuaternion(new Quaternion());
  return out;
}

const horizontal: SupineSupportPlane = { origin: new Vector3(0, -10, 0), normal: new Vector3(0, 1, 0) };
const planes = { pelvis: horizontal, lumbar: horizontal, thorax: horizontal, heelL: horizontal, heelR: horizontal, occiput: horizontal } as const;

describe("a body-LOD approach tier solves the full supine pose", () => {
  it.each(STEMS)("%s approach tier samples the same support surface as full", async (stem) => {
    const full = measureSupineSupportRegions(await load(`${stem}.glb`), planes);
    const approach = measureSupineSupportRegions(await load(`lod/${stem}/tiers/approach.glb`), planes);
    for (const region of ["pelvis", "lumbar", "thorax", "heelL", "heelR", "occiput"] as const) {
      expect(approach[region].samples, `${region} samples`).toBe(full[region].samples);
      expect(approach[region].contactGapMeters, `${region} gap`).toBe(full[region].contactGapMeters);
      expect(approach[region].minGapMeters, `${region} min gap`).toBe(full[region].minGapMeters);
    }
  }, 120_000);

  it.each(SUPINE_STEMS)("%s approach tier head and neck match full on the inclined stretcher", async (stem) => {
    const full = await plantedChain(`${stem}.glb`);
    const repeat = await plantedChain(`${stem}.glb`);
    const approach = await plantedChain(`lod/${stem}/tiers/approach.glb`);
    // Tolerance from the same-tier repeat: two full plants in one process differ by at most 0.36 degrees
    // (peds nurse; 0.004 on these three). Pre-fix the approach tier sat 4-9 degrees off on Robert.
    const repeatSpread = Math.max(...CHAIN.map((name) => full[name].angleTo(repeat[name])));
    const tolerance = Math.max(0.5 * Math.PI / 180, 2 * repeatSpread);
    for (const name of CHAIN) {
      expect(full[name].angleTo(approach[name]) * 180 / Math.PI, `${name} degrees off full`)
        .toBeLessThanOrEqual(tolerance * 180 / Math.PI);
    }
  }, 180_000);
});
