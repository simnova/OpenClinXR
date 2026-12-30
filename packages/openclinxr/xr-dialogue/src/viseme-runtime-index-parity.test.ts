import { BoxGeometry, Group, Mesh, MeshBasicMaterial } from "three";
import { Bone } from "three";
import { describe, expect, it } from "vitest";
import { applyNamedSpeechVisemes } from "@xr-dialogue-lib/viseme-runtime";

const TARGETS = [
  "viseme_sil",
  "viseme_AA",
  "viseme_E",
  "viseme_O",
  "viseme_U",
  "viseme_FF",
  "mouth-elevation",
];

type FakeMesh = {
  name: string;
  morphTargetDictionary: Record<string, number>;
  morphTargetInfluences: number[];
};

type FakeJaw = {
  name: string;
  isBone: boolean;
  rotation: { x: number; y: number; z: number };
  userData: Record<string, unknown>;
};

function fakeMesh(name: string): FakeMesh {
  return {
    name,
    morphTargetDictionary: Object.fromEntries(TARGETS.map((target, index) => [target, index])),
    morphTargetInfluences: TARGETS.map(() => 0),
  };
}

function fakeJaw(): FakeJaw {
  return { name: "jaw", isBone: true, rotation: { x: 0.2, y: 0, z: 0 }, userData: {} };
}

// Real three.js rig: index path (isObject3D === true).
function realRig(): { root: Group; meshes: FakeMesh[]; jaw: Bone } {
  const root = new Group();
  const meshes: FakeMesh[] = [];
  for (const name of ["body", "teeth"]) {
    const built = fakeMesh(name);
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    mesh.name = built.name;
    mesh.morphTargetDictionary = built.morphTargetDictionary;
    mesh.morphTargetInfluences = built.morphTargetInfluences;
    root.add(mesh);
    meshes.push(built);
  }
  const jaw = new Bone();
  jaw.name = "jaw";
  jaw.rotation.x = 0.2;
  root.add(jaw);
  return { root, meshes, jaw };
}

// Structural wrapper: traversal path (no isObject3D).
function structuralRig(): {
  root: { userData: Record<string, unknown>; traverse: (callback: (object: unknown) => void) => void };
  meshes: FakeMesh[];
  jaw: FakeJaw;
} {
  const meshes = [fakeMesh("body"), fakeMesh("teeth")];
  const jaw = fakeJaw();
  return {
    root: {
      userData: {},
      traverse(callback: (object: unknown) => void) {
        for (const mesh of meshes) callback(mesh);
        callback(jaw);
      },
    },
    meshes,
    jaw,
  };
}

describe("viseme runtime index parity", () => {
  it("writes identical influences and jaw rotation through the index and traversal paths", () => {
    const real = realRig();
    const structural = structuralRig();
    for (let frame = 0; frame < 30; frame += 1) {
      const silent = frame < 10;
      const input = silent
        ? { phonemeSequence: ["sil"], progress: 0 }
        : { phonemeSequence: ["sil", "a", "e", "o", "u"], progress: frame / 29 };
      const realResult = applyNamedSpeechVisemes({ root: real.root, activeSpeech: { phonemeSequence: input.phonemeSequence, startedAtMs: 0, durationMs: 1000 } }, input.progress * 1000);
      const structuralResult = applyNamedSpeechVisemes({ root: structural.root, activeSpeech: { phonemeSequence: input.phonemeSequence, startedAtMs: 0, durationMs: 1000 } }, input.progress * 1000);
      expect(structuralResult.appliedMeshCount).toBe(realResult.appliedMeshCount);
      expect(structuralResult.jawBonesTouched).toBe(realResult.jawBonesTouched);
      expect(structural.meshes.map((mesh) => [...mesh.morphTargetInfluences])).toEqual(
        real.meshes.map((mesh) => [...mesh.morphTargetInfluences]),
      );
      expect(structural.jaw.rotation.x).toBe(real.jaw.rotation.x);
    }
  });
});
