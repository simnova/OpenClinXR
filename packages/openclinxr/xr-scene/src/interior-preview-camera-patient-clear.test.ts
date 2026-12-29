/**
 * U7c — the doorway preview eye must not merely see the cast centre: the
 * whole patient must be clear of the door leaf. Measured in the primary
 * care room (2026-12-19): eye (3.03, 0.91, 2.62) to cast centre
 * (-0.05, 0.70, -0.78) passes 6 cm left of the leaf AABB
 * x[1.71, 2.75] z[1.0, 1.1], while the ray to the patient's far corner
 * (0.70, 0.91, -0.33) crosses the leaf — the screenshot shows the leaf
 * covering the body's right half. This fixture reproduces that geometry.
 */
import { Box3, BoxGeometry, Group, Mesh, MeshStandardMaterial, Ray, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { deriveInteriorPreviewCamera } from "@openclinxr/xr-scene";

function fixture() {
  const station = new Group();
  const room = new Group();
  station.add(room);
  const interior = new Mesh(new BoxGeometry(6.5, 2.65, 6.19), new MeshStandardMaterial());
  interior.name = "interior_bounds";
  interior.position.set(0, 1.325, -0.255);
  room.add(interior);
  const hull = new Mesh(new BoxGeometry(6.72, 2.87, 6.41), new MeshStandardMaterial());
  hull.name = "exterior";
  hull.position.set(0, 1.435, -0.255);
  room.add(hull);
  const leaf = new Mesh(new BoxGeometry(1.04, 2.13, 0.1), new MeshStandardMaterial());
  leaf.name = "fixture-slot.door_leaf.leaf";
  leaf.position.set(2.23, 1.06, 1.05);
  station.add(leaf);
  return { station, room, leaf };
}

const PATIENT = { min: [-0.78, 0.49, -1.25] as const, max: [0.7, 0.91, -0.33] as const };

function rayHitsBox(eye: readonly number[], target: readonly number[], box: Box3): boolean {
  const origin = new Vector3().fromArray([...eye]);
  const delta = new Vector3().fromArray([...target]).sub(origin);
  const length = delta.length();
  if (box.containsPoint(origin)) return true;
  const hit = new Ray(origin, delta.normalize()).intersectBox(box, new Vector3());
  return hit !== null && origin.distanceTo(hit) <= length;
}

describe("the doorway preview eye keeps the whole patient clear of the door leaf (U7c)", () => {
  it("rejects the farthest eye whose centre ray clears the leaf but whose far-corner ray crosses it", () => {
    const { station, room } = fixture();
    station.updateMatrixWorld(true);
    const leafBox = new Box3().setFromObject(station.getObjectByName("fixture-slot.door_leaf.leaf")!);
    // The measured trap, independently checked: from the +x doorway eye the
    // centre ray misses the leaf and the far-corner ray hits it.
    expect(rayHitsBox([3.03, 0.91, 2.62], [-0.04, 0.7, -0.79], leafBox)).toBe(false);
    expect(rayHitsBox([3.03, 0.91, 2.62], [0.7, 0.91, -0.33], leafBox)).toBe(true);

    const result = deriveInteriorPreviewCamera({ roomRoot: room, actorWorldBoxes: [PATIENT] });
    expect(result).not.toBeNull();
    if (!result) throw new Error("a fully clear doorway eye exists");
    expect(result.eye.x).toBeLessThan(0);
    const eye = result.eye.toArray();
    for (const cx of [PATIENT.min[0], PATIENT.max[0]]) {
      for (const cy of [PATIENT.min[1], PATIENT.max[1]]) {
        for (const cz of [PATIENT.min[2], PATIENT.max[2]]) {
          expect(rayHitsBox(eye, [cx, cy, cz], leafBox), `corner ${cx},${cy},${cz}`).toBe(false);
        }
      }
    }
  });
});
