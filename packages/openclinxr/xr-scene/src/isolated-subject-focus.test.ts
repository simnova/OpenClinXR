import { BufferGeometry, Float32BufferAttribute, Group, Mesh } from "three";
import { describe, expect, it } from "vitest";

import { computeMeshBounds } from "./camera-fit-to-bounds.js";
import { resolveFocus } from "./isolated-subject-focus.js";

/**
 * J2-7: focus=head must derive the same head box whether or not the strand
 * subtree is attached. Strand ribbons are shader-displaced from a guide
 * texture — their raw geometry positions are tens of metres out (measured
 * y 18-36 m on the G2 person) — so they must never enter the derivation.
 */
function ringPoints(y: number, radius: number, count = 24): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const a = (i / count) * Math.PI * 2;
    out.push(Math.cos(a) * radius, y, Math.sin(a) * radius);
  }
  return out;
}

function bodyMesh(): Mesh {
  const positions: number[] = [];
  // Torso/legs mass below the candidate band.
  for (let y = 0.05; y <= 1.0; y += 0.05) positions.push(...ringPoints(y, 0.16));
  // Shoulders below the neck. Dense sampling (1 cm steps) so every profile
  // slice in the candidate band carries points, as a real body mesh does.
  for (let y = 1.01; y <= 1.24; y += 0.01) positions.push(...ringPoints(y, 0.2));
  // Neck constriction (the profile minimum below the skull).
  for (let y = 1.25; y <= 1.35; y += 0.01) positions.push(...ringPoints(y, 0.045));
  // Skull.
  for (let y = 1.36; y <= 1.7; y += 0.01) positions.push(...ringPoints(y, 0.105));
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  const mesh = new Mesh(geometry);
  mesh.name = "body";
  return mesh;
}

function strandSubtree(): Group {
  // Raw ribbon positions, tens of metres out — exactly the pollution the
  // derivation must ignore.
  const positions: number[] = [];
  for (let i = 0; i < 64; i += 1) positions.push(i * 0.4, 18 + i * 0.28, -i * 0.2);
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  const mesh = new Mesh(geometry);
  mesh.name = "strand_hair_lod0";
  const group = new Group();
  group.name = "strand_hair";
  group.add(mesh);
  return group;
}

describe("resolveFocus head box ignores the strand subtree (J2-7)", () => {
  it("derives the identical head box with and without strands attached", () => {
    const without = new Group();
    without.add(bodyMesh());
    without.updateMatrixWorld(true);
    const plain = resolveFocus(without, "head", computeMeshBounds(without));

    const withStrands = new Group();
    withStrands.add(bodyMesh());
    withStrands.add(strandSubtree());
    withStrands.updateMatrixWorld(true);
    // The whole-subject bounds the lab passes in DO include the raw strand
    // positions here; the head derivation must still ignore them.
    expect(computeMeshBounds(withStrands).max.y).toBeGreaterThan(30);
    const stranded = resolveFocus(withStrands, "head", computeMeshBounds(withStrands));

    expect(stranded.focusRegion?.kind).toBe("head_box");
    expect(stranded.focusRegion).toEqual(plain.focusRegion);
    expect(stranded.frameBounds.min.toArray()).toEqual(plain.frameBounds.min.toArray());
    expect(stranded.frameBounds.max.toArray()).toEqual(plain.frameBounds.max.toArray());
    // And the box is the body's head (top band above the neck cut), not the strands.
    expect(plain.frameBounds.max.y).toBeLessThan(1.75);
    expect(plain.frameBounds.min.y).toBeGreaterThan(1.2);
  });
});
