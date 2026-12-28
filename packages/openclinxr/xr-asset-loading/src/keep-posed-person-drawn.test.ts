import { readFileSync } from "node:fs";
import { Bone, BufferAttribute, BufferGeometry, Frustum, Group, Matrix4, Mesh, MeshBasicMaterial, PerspectiveCamera, Skeleton, SkinnedMesh } from "three";
import { describe, expect, it } from "vitest";
import { keepPosedPersonDrawn } from "./keep-posed-person-drawn.js";

function personWithEye() {
  const head = new Bone();
  const eyeGeometry = new BufferGeometry();
  eyeGeometry.setAttribute("position", new BufferAttribute(new Float32Array([-0.01, 0, 0, 0.01, 0, 0, 0, 0.01, 0]), 3));
  eyeGeometry.setAttribute("skinIndex", new BufferAttribute(new Uint16Array(12), 4));
  eyeGeometry.setAttribute("skinWeight", new BufferAttribute(new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), 4));
  const eye = new SkinnedMesh(eyeGeometry, new MeshBasicMaterial());
  eye.add(head);
  eye.bind(new Skeleton([head]), new Matrix4());
  const badge = new Mesh(new BufferGeometry(), new MeshBasicMaterial());
  const person = new Group();
  person.add(eye, badge);
  return { person, head, eye, badge };
}

describe("keepPosedPersonDrawn", () => {
  it("covers the case three gets wrong: an eye that moved after its bounds were worked out", () => {
    const { person, head, eye, badge } = personWithEye();
    person.updateMatrixWorld(true);
    eye.computeBoundingSphere();
    head.position.set(0, -0.4, 0);
    person.updateMatrixWorld(true);
    const camera = new PerspectiveCamera(26, 1);
    camera.position.set(0, -0.4, 0.8);
    camera.updateMatrixWorld(true);
    const view = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    expect(view.intersectsObject(eye), "straight ahead, yet judged out of view").toBe(false);
    keepPosedPersonDrawn(person);
    expect(eye.frustumCulled).toBe(false);
    expect(badge.frustumCulled, "unskinned parts keep the ordinary check").toBe(true);
  });

  it("is applied to every loaded person", () => {
    const loader = readFileSync(new URL("./generated-loaders.ts", import.meta.url), "utf8");
    expect(loader).toContain("keepPosedPersonDrawn(humanoid);\n      actorSlot.add(humanoid);");
  });
});
