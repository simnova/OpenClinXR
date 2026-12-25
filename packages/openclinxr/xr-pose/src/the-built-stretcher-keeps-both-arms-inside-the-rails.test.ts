/**
 * P2 §3 / P3 — on the built (measured GLB) stretcher both arms rest on the
 * mattress inside the side rails, hands relaxed.
 *
 * Rail width is measured here from the real bank stretcher GLB
 * (apps/ui-xr/public/xr-assets/medical-equipment/stretcher-sketchfab-ccby.glb):
 * vertices above deck+0.05 m (deck 0.725 m from its provenance record)
 * within the central 1.7 m of length start at |width-centre| 0.331 m, and
 * the rail tops stand at ~0.86 m. The production constant
 * BUILT_STRETCHER_RAIL_INNER_HALF_WIDTH_METERS (0.33 m) rounds that
 * measurement down; this test pins the constant to within 2 mm below the
 * measured value so the two cannot drift apart silently.
 *
 * Skin, not only bones: forearm and hand skin vertices are classified by
 * dominant bone exactly as supine-hand-rest's limbPoints does, and their
 * maximum lateral distance from the deck centre must stay at least
 * SKIN_MARGIN_METERS (0.005 m, stated here) inside the measured rail
 * inner faces on both sides. Measured in this harness (P3): forearm skin
 * max 0.323 m (L) / 0.322 m (R), hand skin max 0.211 m both sides, against
 * the 0.331 m measured rail — an 8 mm actual margin at the elbow.
 */
import { readFileSync } from "node:fs";
import { Group, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { describe, expect, it } from "vitest";
import { findSupineBone } from "./hob-extremity-flex.js";
import { applyAndPlantSupineOnDeck } from "./index.js";
import { BUILT_STRETCHER_RAIL_INNER_HALF_WIDTH_METERS } from "./supine-support-contact.js";

const SLOT_X = -2.05;
const SLOT_Z = -0.75;
const SKIN_MARGIN_METERS = 0.005;

async function loadGlb(relPath: string): Promise<Group> {
  const bytes = readFileSync(new URL(relPath, import.meta.url));
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString());
  const binLength = bytes.readUInt32LE(20 + jsonLength);
  json.buffers[0].uri = `data:application/octet-stream;base64,${bytes.subarray(28 + jsonLength, 28 + jsonLength + binLength).toString("base64")}`;
  for (const material of json.materials ?? []) {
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

function shippedBody(): Promise<Group> {
  return loadGlb("../../../../apps/ui-xr/public/generated-humanoids/mpfb-gown-adult-patient.glb");
}

/** Rail inner half-width measured from the real stretcher GLB vertices. */
async function measuredRailInnerHalfWidth(): Promise<number> {
  const provenance = JSON.parse(
    readFileSync(new URL("../../../../apps/ui-xr/public/xr-assets/medical-equipment/stretcher-sketchfab-ccby.provenance.json", import.meta.url), "utf8"),
  ) as { measuredNormalize: { deckTopM: number } };
  const deckTop = provenance.measuredNormalize.deckTopM;
  const stretcher = await loadGlb("../../../../apps/ui-xr/public/xr-assets/medical-equipment/stretcher-sketchfab-ccby.glb");
  stretcher.updateMatrixWorld(true);
  const points: Vector3[] = [];
  stretcher.traverse((object) => {
    const mesh = object as import("three").Mesh;
    const position = mesh.geometry?.getAttribute("position");
    if (!position) return;
    const v = new Vector3();
    for (let i = 0; i < position.count; i += 1) {
      points.push(v.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld).clone());
    }
  });
  expect(points.length).toBeGreaterThan(0);
  const min = new Vector3(Infinity, Infinity, Infinity);
  const max = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const p of points) {
    min.min(p);
    max.max(p);
  }
  const extent = max.clone().sub(min);
  // Width axis = the horizontal axis spanning ~0.72 m; length = the other (~2 m).
  const widthAxis: "x" | "z" = Math.abs(extent.x - 0.72) < Math.abs(extent.z - 0.72) ? "x" : "z";
  const lengthAxis: "x" | "z" = widthAxis === "x" ? "z" : "x";
  const widthCenter = (min[widthAxis] + max[widthAxis]) / 2;
  const lengthCenter = (min[lengthAxis] + max[lengthAxis]) / 2;
  let railInner = Infinity;
  for (const p of points) {
    if (Math.abs(p[lengthAxis] - lengthCenter) < 0.85 && p.y > deckTop + 0.05) {
      railInner = Math.min(railInner, Math.abs(p[widthAxis] - widthCenter));
    }
  }
  return railInner;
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

type SkinLike = {
  isSkinnedMesh?: boolean;
  name: string;
  geometry?: { attributes?: { position?: import("three").BufferAttribute; skinIndex?: import("three").BufferAttribute; skinWeight?: import("three").BufferAttribute } };
  skeleton?: { bones: Array<{ name: string }> };
  getVertexPosition?: (index: number, target: Vector3) => Vector3;
  matrixWorld: import("three").Matrix4;
};

/**
 * Skin lateral envelope by dominant bone, mirroring supine-hand-rest's
 * limbPoints classification (anatomical body only; hand family =
 * wrist|finger|metacarpal, forearm family = lowerarm|forearm).
 */
function skinLateralMax(root: Group, side: string, family: "hand" | "forearm"): { max: number; count: number } {
  root.updateMatrixWorld(true);
  let max = 0;
  let count = 0;
  root.traverse((object) => {
    const mesh = object as unknown as SkinLike;
    if (!mesh.isSkinnedMesh || !/mpfb.*body|reference_body/iu.test(mesh.name)) return;
    const { position, skinIndex, skinWeight } = mesh.geometry?.attributes ?? {};
    if (!position || !skinIndex || !skinWeight || !mesh.skeleton || !mesh.getVertexPosition) return;
    const bones = mesh.skeleton.bones;
    for (let i = 0; i < position.count; i += 1) {
      const weights = [skinWeight.getX(i), skinWeight.getY(i), skinWeight.getZ(i), skinWeight.getW(i)];
      const lane = weights.indexOf(Math.max(...weights));
      const indices = [skinIndex.getX(i), skinIndex.getY(i), skinIndex.getZ(i), skinIndex.getW(i)];
      const name = bones[indices[lane] ?? 0]?.name.replaceAll(".", "") ?? "";
      if (!name.endsWith(side) || !(family === "hand" ? /wrist|finger|metacarpal/iu : /lowerarm|forearm/iu).test(name)) continue;
      count += 1;
      const p = mesh.getVertexPosition(i, new Vector3()).applyMatrix4(mesh.matrixWorld);
      max = Math.max(max, Math.abs(p.z - SLOT_Z));
    }
  });
  return { max, count };
}

describe("built stretcher arms inside the rails (P2/P3)", () => {
  it("both forearms and hands rest on the mattress inside both rails, hands on the deck", async () => {
    const railInner = await measuredRailInnerHalfWidth();
    // Measured 0.331 m on the bank GLB; the production constant rounds it down.
    expect(railInner, "measured rail inner half-width").toBeGreaterThanOrEqual(0.33);
    expect(railInner, "measured rail inner half-width").toBeLessThanOrEqual(0.332);
    expect(BUILT_STRETCHER_RAIL_INNER_HALF_WIDTH_METERS, "code constant derives from the measured rail").toBeLessThanOrEqual(railInner);
    expect(BUILT_STRETCHER_RAIL_INNER_HALF_WIDTH_METERS, "code constant within 2mm below measured rail").toBeGreaterThanOrEqual(railInner - 0.002);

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
    const skinLimit = railInner - SKIN_MARGIN_METERS;
    for (const side of ["L", "R"] as const) {
      expect(lateralOf(root, `forearm${side}`), `forearm${side} bone inside rail`).toBeLessThanOrEqual(BUILT_STRETCHER_RAIL_INNER_HALF_WIDTH_METERS - 0.03);
      expect(lateralOf(root, `hand${side}`), `hand${side} bone inside rail`).toBeLessThanOrEqual(BUILT_STRETCHER_RAIL_INNER_HALF_WIDTH_METERS - 0.03);
      expect(fingertipLateralMax(root, side), `fingertips ${side} inside rail`).toBeLessThanOrEqual(BUILT_STRETCHER_RAIL_INNER_HALF_WIDTH_METERS - 0.01);
      const forearmSkin = skinLateralMax(root, side, "forearm");
      const handSkin = skinLateralMax(root, side, "hand");
      expect(forearmSkin.count, `forearm${side} skin vertices sampled`).toBeGreaterThan(0);
      expect(handSkin.count, `hand${side} skin vertices sampled`).toBeGreaterThan(0);
      expect(forearmSkin.max, `forearm${side} skin inside rail by ${SKIN_MARGIN_METERS} m`).toBeLessThanOrEqual(skinLimit);
      expect(handSkin.max, `hand${side} skin inside rail by ${SKIN_MARGIN_METERS} m`).toBeLessThanOrEqual(skinLimit);
    }
  }, 60_000);
});
