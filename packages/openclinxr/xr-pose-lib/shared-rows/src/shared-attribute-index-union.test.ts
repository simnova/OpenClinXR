/**
 * S1 RED test for the aisha-sweater consumer fix (diag cap50 ruling: fix the
 * consumers, never the GLB). All mesh/index values below are ILLUSTRATIVE and
 * hand-built (say so): they pin the ONE helper contract through its public
 * entry (`sharedPositionEntryFor`), not any shipped GLB.
 *
 * Contract: every primitive/mesh that shares one attribute set may claim only
 * the vertex rows its indices reference, deduped per shared attribute set. The
 * solver reaches it through the single shared rows module
 * (supine-shared-position-rows.ts), which the meters import from the shared-rows
 * part entrypoint. A carrier alone on its set resolves no entry (callers keep
 * their legacy all-rows path, so actors without shared sets measure
 * bit-identical).
 */
import { readFileSync } from "node:fs";
import { BufferGeometry, Float32BufferAttribute, Group, MeshBasicMaterial, SkinnedMesh, Uint16BufferAttribute } from "three";
import { describe, expect, it } from "vitest";
import { sharedPositionEntryFor, type SkinnedLike } from "@xr-pose-lib/shared-rows";

function sharedPosition(vertexCount = 12): Float32BufferAttribute {
  const flat: number[] = [];
  for (let i = 0; i < vertexCount; i += 1) flat.push(0, i, 0);
  return new Float32BufferAttribute(flat, 3);
}

function meshWith(
  name: string,
  position: Float32BufferAttribute,
  indexRows: number[] | null,
  groups?: Array<{ start: number; count: number }>,
): SkinnedMesh {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", position);
  if (indexRows !== null) geometry.setIndex(new Uint16BufferAttribute(indexRows, 1));
  for (const group of groups ?? []) geometry.addGroup(group.start, group.count, 0);
  const mesh = new SkinnedMesh(geometry, new MeshBasicMaterial());
  mesh.name = name;
  return mesh;
}

function entryFor(meshes: SkinnedMesh[]) {
  const root = new Group();
  for (const mesh of meshes) root.add(mesh);
  root.updateMatrixWorld(true);
  return sharedPositionEntryFor(meshes[0]! as unknown as SkinnedLike);
}

describe("shared attribute rows through sharedPositionEntryFor (illustrative hand-built meshes, not GLB data)", () => {
  it("unions referenced rows across a shared set, deduped, never sampling unreferenced rows", () => {
    const position = sharedPosition();
    const a = meshWith("test_mesh_A", position, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const b = meshWith("test_mesh_B", position, [8, 9, 10]);
    const entry = entryFor([a, b])!;
    expect(entry).not.toBeNull();
    expect([...entry.union].sort((x, y) => x - y)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(entry.union.has(11), "row 11 is referenced by no index and must never be sampled").toBe(false);
    expect([...entry.ownRows[0]!].sort((x, y) => x - y)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect([...entry.ownRows[1]!].sort((x, y) => x - y)).toEqual([8, 9, 10]);
  });

  it("a mesh alone on its set resolves no entry (legacy all-rows path stays)", () => {
    const position = sharedPosition();
    const solo = meshWith("test_mesh_solo", position, [0, 2, 4]);
    expect(entryFor([solo])).toBeNull();
  });

  it("CW-1: an appended mesh with an EMPTY index contributes 0 samples and 0 meter rows", () => {
    const position = sharedPosition();
    const base = meshWith("test_mesh_A", position, [0, 1, 2]);
    const appended = meshWith("test_mesh_B", position, []);
    const entry = entryFor([base, appended])!;
    expect(entry).not.toBeNull();
    expect([...entry.union].sort((x, y) => x - y)).toEqual([0, 1, 2]);
    expect(entry.ownRows[1]!.size).toBe(0);
  });

  it("a non-indexed mesh claims every row; ranges restrict to rendered groups; OOB rows are skipped", () => {
    const position = sharedPosition();
    const indexed = meshWith("test_mesh_A", position, [2, 9999, 9999, 4], [{ start: 0, count: 4 }]);
    const full = meshWith("test_mesh_B", position, null);
    const entry = entryFor([indexed, full])!;
    expect(entry).not.toBeNull();
    expect([...entry.ownRows[0]!].sort((x, y) => x - y)).toEqual([2, 4]);
    expect(entry.ownRows[1]!.size).toBe(12);
    expect(entry.union.size).toBe(12);
    // ranges: only the rendered group (index elements 2..3) participates
    const rangedPosition = sharedPosition();
    const ranged = meshWith("test_mesh_A", rangedPosition, [5, 6, 7, 8], [{ start: 2, count: 2 }]);
    const solo = meshWith("test_mesh_B", rangedPosition, [0]);
    const rangedEntry = entryFor([ranged, solo])!;
    expect([...rangedEntry.ownRows[0]!].sort((x, y) => x - y)).toEqual([7, 8]);
  });

  it("P3 one-contract: the shared rows reach the helper through one shared module, never a copy", () => {
    const rows = readFileSync(new URL("./supine-shared-position-rows.ts", import.meta.url), "utf8");
    // (2026-12-13 carve: the two garment-surface meter tests that also asserted this
    // were deleted with their evidence; the shared-rows assertions below are
    // the remaining consumers of the one-contract rule on this side. The solver
    // side is asserted in the supine-support part's own contract test.)
    expect(rows, "rows module imports the helper module").toContain("shared-attribute-index-union.js");
    expect(rows, "rows module imports the helper symbol").toContain("resolveSharedAttributeRows");
  });
});
