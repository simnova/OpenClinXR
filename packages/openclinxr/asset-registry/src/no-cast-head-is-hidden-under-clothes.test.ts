import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Garment stages move body triangles between the drawn skin and the invisible `openclinxr_hidden_*` primitives.
 * A visibility test that lets the body occlude itself also hides the mouth and the lid folds, which show as holes as
 * soon as the actor speaks or blinks. Triangles that follow the head or the jaw always stay drawn.
 */
const DIR = process.env["OPENCLINXR_CAST_DIR"] ??
  join(fileURLToPath(new URL(".", import.meta.url)), "../../../../apps/ui-xr/public/generated-humanoids");

type Accessor = { bufferView: number; byteOffset?: number; componentType: number; count: number };
type Gltf = {
  accessors: Accessor[];
  bufferViews: Array<{ byteOffset?: number; byteStride?: number }>;
  materials: Array<{ name: string }>;
  meshes: Array<{ name: string; primitives: Array<{ attributes: Record<string, number>; indices: number; material: number }> }>;
  nodes: Array<{ name: string; mesh?: number; skin?: number }>;
  skins: Array<{ joints: number[] }>;
};

function headTriangles(path: string): { drawn: number; hidden: number } {
  const bytes = readFileSync(path);
  const size = bytes.readUInt32LE(12);
  const gltf = JSON.parse(bytes.toString("utf8", 20, 20 + size)) as Gltf;
  const reader = (index: number, width: number): ((row: number, column: number) => number) => {
    const a = gltf.accessors[index] as Accessor;
    const view = gltf.bufferViews[a.bufferView];
    const item = a.componentType === 5121 ? 1 : a.componentType === 5123 ? 2 : 4;
    const start = 28 + size + (view?.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const stride = view?.byteStride ?? item * width;
    return (row, column) => {
      const at = start + row * stride + column * item;
      if (a.componentType === 5126) return bytes.readFloatLE(at);
      return item === 1 ? bytes.readUInt8(at) : item === 2 ? bytes.readUInt16LE(at) : bytes.readUInt32LE(at);
    };
  };
  const count = { drawn: 0, hidden: 0 };
  for (const node of gltf.nodes) {
    const mesh = node.mesh === undefined ? undefined : gltf.meshes[node.mesh];
    if (!mesh?.name.endsWith("_body")) continue;
    const joints = gltf.skins[node.skin as number]?.joints ?? [];
    const onHead = new Set(joints.flatMap((j, k) => (/^(head|jaw)$/i.test(gltf.nodes[j]?.name ?? "") ? [k] : [])));
    for (const primitive of mesh.primitives) {
      const weight = reader(primitive.attributes["WEIGHTS_0"] as number, 4);
      const joint = reader(primitive.attributes["JOINTS_0"] as number, 4);
      const index = reader(primitive.indices, 1);
      const follows = (v: number): boolean => {
        let head = 0;
        let all = 0;
        for (let k = 0; k < 4; k++) {
          all += weight(v, k);
          if (onHead.has(joint(v, k))) head += weight(v, k);
        }
        return head > all / 2;
      };
      const hidden = gltf.materials[primitive.material]?.name.startsWith("openclinxr_hidden_") ? "hidden" : "drawn";
      const n = gltf.accessors[primitive.indices]?.count ?? 0;
      for (let t = 0; t < n; t += 3) if ([0, 1, 2].every((k) => follows(index(t + k, 0)))) count[hidden]++;
    }
  }
  return count;
}

describe("cast heads stay drawn", () => {
  for (const file of readdirSync(DIR).filter((f) => /^mpfb-.*\.glb$/.test(f))) {
    it(file, () => {
      const { drawn, hidden } = headTriangles(join(DIR, file));
      expect(drawn).toBeGreaterThan(1000);
      expect(hidden).toBe(0);
    });
  }
});
