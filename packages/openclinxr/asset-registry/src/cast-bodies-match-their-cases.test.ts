import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { listShippedCastScenarioIds } from "@openclinxr/asset-registry";
import { resolveScenarioActorCast } from "@openclinxr/asset-registry/runtime-bundles";
import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import { describe, expect, it } from "vitest";

/**
 * The shipped people have the body their case describes. Everything is read from the model files, so a new bake of any
 * person is checked without a recorded number to update.
 *
 * Height: a case that states height_cm gets a body within 2 cm of it.
 * Shoes: the part of the foot at shoe level stays inside the shoe it is on. A shoe generator once left toes outside.
 * Belly: the one pregnant patient has a pregnant belly, and nobody else does. A re-bake can drop the belly without any
 * other sign. Depth of the middle of the belly over height: 0.224 for her, 0.128 to 0.141 for everyone else.
 * Speech: each speech shape moves the mouth. A shape that is present but empty plays as a closed mouth.
 */
const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO = join(HERE, "../../../..");
const HUMANOIDS = "apps/ui-xr/public/generated-humanoids/";
const DIR = process.env["OPENCLINXR_CAST_DIR"] ?? join(REPO, HUMANOIDS);
const PREGNANT = new Set(["patient_aisha_khan_v1"]);
const PREGNANT_BELLY = 0.18; // midway between 0.141 and 0.224
const HEIGHT_TOL = 0.02; // m
const SHOE_TOL = 0.002; // m
const MOUTH_MOVES = 0.002; // m; the smallest shipped shape (TH) moves 2.7 mm
const SPEECH_SHAPES = ["aa", "CH", "DD", "E", "FF", "I", "kk", "nn", "O", "PP", "RR", "SS", "TH", "U"];

type Slice = { bufferView: number; byteOffset?: number; componentType: number };
type Accessor = Partial<Slice> & { componentType: number; count: number; type: string; sparse?: { count: number; indices: Slice; values: Omit<Slice, "componentType"> } };
type Primitive = { attributes: Record<string, number>; indices: number; targets?: Array<Record<string, number>> };
type Mesh = { name: string; primitives: Primitive[]; extras?: { targetNames?: string[] } };
type Gltf = { accessors: Accessor[]; bufferViews: Array<{ byteOffset?: number; byteStride?: number }>; meshes: Mesh[] };
type Vec = [number, number, number];

function load(path: string) {
  const bytes = readFileSync(path);
  const size = bytes.readUInt32LE(12);
  const gltf = JSON.parse(bytes.toString("utf8", 20, 20 + size)) as Gltf;
  const slice = (s: Slice, count: number, width: number): number[][] => {
    const view = gltf.bufferViews[s.bufferView];
    const item = s.componentType === 5121 ? 1 : s.componentType === 5123 ? 2 : 4;
    const start = 28 + size + (view?.byteOffset ?? 0) + (s.byteOffset ?? 0);
    const stride = view?.byteStride ?? item * width;
    const read = (at: number): number => {
      if (s.componentType === 5126) return bytes.readFloatLE(at);
      return item === 4 ? bytes.readUInt32LE(at) : bytes.readUIntLE(at, item);
    };
    return Array.from({ length: count }, (_row, r) => Array.from({ length: width }, (_col, c) => read(start + r * stride + c * item)));
  };
  const rows = (index: number): number[][] => {
    const a = gltf.accessors[index] as Accessor;
    const width = a.type === "VEC3" ? 3 : 1;
    const out = a.bufferView === undefined
      ? Array.from({ length: a.count }, () => new Array<number>(width).fill(0))
      : slice(a as Slice, a.count, width);
    if (a.sparse) {
      const values = slice({ ...a.sparse.values, componentType: a.componentType }, a.sparse.count, width);
      slice(a.sparse.indices, a.sparse.count, 1).forEach(([id], i) => { out[id as number] = values[i] as number[]; });
    }
    return out;
  };
  const points = (meshes: Mesh[]): Vec[] => meshes.flatMap((m) => m.primitives.flatMap((p) => rows(p.attributes["POSITION"] as number) as Vec[]));
  const body = gltf.meshes.filter((m) => m.name.endsWith("_body"));
  const shoes = points(gltf.meshes.filter((m) => /footwear|shoe|boot|slipper/iu.test(m.name)));
  const skin = points(body);
  const [low, high] = range(skin, 1);
  return { rows, body, shoes, skin, low, height: high - low };
}

function range(points: Vec[], axis: 0 | 1 | 2): [number, number] {
  return points.reduce<[number, number]>(([lo, hi], p) => [Math.min(lo, p[axis]), Math.max(hi, p[axis])], [Infinity, -Infinity]);
}

/** How far the foot reaches out of its own shoe at shoe level, sideways, forwards, backwards or down. */
function footOutsideShoe(skin: Vec[], shoes: Vec[], low: number, height: number): number {
  let worst = 0;
  for (const side of [1, -1]) {
    const shoe = shoes.filter((p) => p[0] * side > 0);
    const [bottom, top] = range(shoe, 1);
    const [left, right] = range(shoe, 0);
    const [back, front] = range(shoe, 2);
    const foot = skin.filter((p) => p[0] * side > 0 && p[1] < Math.min(top, low + 0.06 * height));
    expect(foot.length, "skin vertices at shoe level").toBeGreaterThan(100);
    for (const [x, y, z] of foot) worst = Math.max(worst, bottom - y, left - x, x - right, back - z, z - front);
  }
  return worst;
}

const actors = listShippedCastScenarioIds().flatMap((id) => resolveScenarioActorCast(id));
const pathOf = (asset: string): string => (asset.startsWith(HUMANOIDS) ? join(DIR, asset.slice(HUMANOIDS.length)) : join(REPO, asset));
// The inspection bodies in the same folder play no part in a case, so only people a case casts are measured.
const people = [...new Set(actors.map((a) => a.assetPath))].sort((a, b) => Number(a > b) - Number(a < b));

describe("cast bodies match their cases", () => {
  it("covers a cast, a pregnant patient and stated heights", () => {
    expect(people.length).toBeGreaterThan(0);
    expect(actors.filter((a) => PREGNANT.has(a.actorId)).length).toBeGreaterThan(0);
  });

  for (const asset of people) {
    it(`${basename(asset)} has its shoes on, its case's belly and a mouth that speaks`, () => {
      const { rows, body, shoes, skin, low, height } = load(pathOf(asset));
      expect(footOutsideShoe(skin, shoes, low, height), "foot outside its shoe (m)").toBeLessThan(SHOE_TOL);

      const belly = range(skin.filter((p) => p[1] > low + 0.55 * height && p[1] < low + 0.66 * height && Math.abs(p[0]) < 0.08 * height), 2);
      const pregnant = actors.some((a) => PREGNANT.has(a.actorId) && a.assetPath === asset);
      expect((belly[1] - belly[0]) / height > PREGNANT_BELLY, "pregnant belly").toBe(pregnant);

      const mesh = body[0] as Mesh;
      const still = SPEECH_SHAPES.filter((shape) => {
        const target = mesh.extras?.targetNames?.indexOf(`viseme_${shape}`) ?? -1;
        if (target < 0) return true;
        return !mesh.primitives.some((p) => {
          const at = rows(p.attributes["POSITION"] as number) as Vec[];
          return rows(p.targets?.[target]?.["POSITION"] as number).some((d, i) =>
            Math.hypot(...d) > MOUTH_MOVES && (at[i] as Vec)[1] > low + 0.8 * height);
        });
      });
      expect(still, "speech shapes that do not move the mouth").toEqual([]);
    }, 60_000);
  }

  for (const scenario of scenarioBank) for (const actor of scenario.actors) {
    const stated = actor.phenotype?.height_cm;
    if (stated === undefined) continue;
    it(`${actor.actorId} stands ${stated} cm tall`, () => {
      const cast = resolveScenarioActorCast(scenario.scenarioId).find((a) => a.actorId === actor.actorId);
      const { height } = load(pathOf(cast?.assetPath ?? "not-cast"));
      expect(Math.abs(height - stated / 100), `the model stands ${height.toFixed(3)} m`).toBeLessThan(HEIGHT_TOL);
    }, 60_000);
  }
});
