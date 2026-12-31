import { applyMaterialOverrides } from "@openclinxr/xr-scene";
import { applySkinOverride } from "@xr-scene-lib/subject-lab";
import { Group, Mesh, MeshStandardMaterial } from "three";
import { describe, expect, it } from "vitest";

function person(): Group {
  const root = new Group();
  for (const name of ["shirt", "eyes"]) {
    const mesh = new Mesh();
    mesh.name = `${name}_mesh`;
    mesh.material = new MeshStandardMaterial({ name });
    root.add(mesh);
  }
  return root;
}

describe("a material override that matches nothing is refused, with the names that exist", () => {
  it("lists meshes and materials in order", async () => {
    await expect(applyMaterialOverrides(person(), [{ match: "trousers" }])).rejects.toThrow('["eyes_mesh|eyes","shirt_mesh|shirt"]');
  });

  it("lists materials in order when no skin is found", async () => {
    await expect(applySkinOverride(person(), {})).rejects.toThrow('["eyes","shirt"]');
  });
});
