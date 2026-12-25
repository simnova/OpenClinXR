/**
 * P2 §3 — on the built (measured GLB) stretcher both arms rest on the
 * mattress inside the side rails, hands relaxed. The GLB rail inner faces
 * measure 0.33 m either side of the deck centre (surface-sampled from
 * stretcher-sketchfab-ccby.glb: rail-top samples y>deck+0.03 start at
 * |lateral| 0.331, mattress half-width 0.36), and the rail tops stand at
 * ~0.86 m against the 0.725 m deck, so a forearm or hand crossing 0.33 m
 * at deck height passes through the rail.
 */
import { readFileSync } from "node:fs";
import { Group, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { describe, expect, it } from "vitest";
import { findSupineBone } from "./hob-extremity-flex.js";
import { applyAndPlantSupineOnDeck } from "./index.js";

const RAIL_INNER_HALF_WIDTH_METERS = 0.33;
const SLOT_X = -2.05;
const SLOT_Z = -0.75;

async function shippedBody(asset = "mpfb-gown-adult-patient.glb"): Promise<Group> {
  const bytes = readFileSync(new URL(`../../../../apps/ui-xr/public/generated-humanoids/${asset}`, import.meta.url));
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString());
  const binLength = bytes.readUInt32LE(20 + jsonLength);
  json.buffers[0].uri = `data:application/octet-stream;base64,${bytes.subarray(28 + jsonLength, 28 + jsonLength + binLength).toString("base64")}`;
  for (const material of json.materials) {
    delete material.normalTexture;
    delete material.occlusionTexture;
    delete material.emissiveTexture;
    delete material.pbrMetallicRoughness?.baseColorTexture;
    delete material.pbrMetallicRoughness?.metallicRoughnessTexture;
  }
  json.images = [];
  json.textures = [];
  const platform = globalThis as unknown as { ProgressEvent?: typeof Event };
  if (!platform.ProgressEvent) platform.ProgressEvent = class extends Event {};
  return (await new GLTFLoader().parseAsync(JSON.stringify(json), "")).scene;
}

function lateralOf(root: Group, boneName: string): number {
  const bone = findSupineBone(root, boneName);
  if (bone === null) throw new Error(`bone ${boneName} not found`);
  return Math.abs(bone.getWorldPosition(new Vector3()).z - SLOT_Z);
}

function fingertipLateralMax(root: Group, side: "L" | "R"): number {
  let max = 0;
  for (let finger = 1; finger <= 5; finger += 1) {
    const bone = findSupineBone(root, `finger${finger}-3${side}`, `finger${finger}-3.${side}`);
    if (bone !== null) max = Math.max(max, Math.abs(bone.getWorldPosition(new Vector3()).z - SLOT_Z));
  }
  return max;
}

describe("built stretcher arms inside the rails (P2)", () => {
  it("both forearms and hands rest on the mattress inside both rails, hands on the deck", async () => {
    const root = await shippedBody();
    const slot = new Group();
    slot.position.set(SLOT_X, 0, SLOT_Z);
    slot.userData["openClinXrBuiltStretcherSupport"] = true;
    slot.userData["fixtureSlotId"] = "stretcher";
    slot.userData["deckTopYMeters"] = 0.725;
    const scene = new Group();
    scene.add(slot, root);
    scene.updateMatrixWorld(true);

    applyAndPlantSupineOnDeck(root, {
      stretcher: slot,
      deckTopWorldY: 0.725,
      deckCenter: { x: SLOT_X, z: SLOT_Z },
    });
    root.updateMatrixWorld(true);

    const candidates = root.userData["openClinXrSupineHandCandidate"] as Array<{
      side: string;
      unresolved: string | null;
      accepted?: boolean;
      hand: { contactGap: number | null; minGap: number | null };
      forearm: { contactGap: number | null; minGap: number | null };
    }>;
    expect(candidates, "both arm candidates present").toHaveLength(2);
    for (const row of candidates) {
      expect(row.unresolved, `side ${row.side} accepted`).toBeNull();
      expect(row.hand.contactGap, `side ${row.side} hand on deck`).not.toBeNull();
      expect(row.hand.contactGap!, `side ${row.side} hand float`).toBeLessThanOrEqual(0.025);
      expect(row.hand.minGap!, `side ${row.side} hand penetration`).toBeGreaterThanOrEqual(-0.02);
      expect(row.forearm.contactGap, `side ${row.side} forearm on deck`).not.toBeNull();
      expect(row.forearm.contactGap!, `side ${row.side} forearm float`).toBeLessThanOrEqual(0.025);
      expect(row.forearm.minGap!, `side ${row.side} forearm penetration`).toBeGreaterThanOrEqual(-0.02);
    }

    // Rail clearance: joint centres inside the rail inner faces with room
    // for the skin around them; fingertips (thinnest) may reach closest.
    for (const side of ["L", "R"] as const) {
      expect(lateralOf(root, `forearm${side}`), `forearm${side} inside rail`).toBeLessThanOrEqual(RAIL_INNER_HALF_WIDTH_METERS - 0.03);
      expect(lateralOf(root, `hand${side}`), `hand${side} inside rail`).toBeLessThanOrEqual(RAIL_INNER_HALF_WIDTH_METERS - 0.03);
      expect(fingertipLateralMax(root, side), `fingertips ${side} inside rail`).toBeLessThanOrEqual(RAIL_INNER_HALF_WIDTH_METERS - 0.01);
    }
  }, 60_000);
});
