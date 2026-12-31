import { deriveForearmFocusBounds, deriveNeckCloseFocusBounds } from "@xr-scene-lib/body-focus";
import { Bone, Box3, BufferGeometry, Float32BufferAttribute, Group, Mesh, Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3 } from "three";
import { describe, expect, it } from "vitest";

type Point = { joint: string; at: [number, number, number]; pull?: string };

/** A skinned body whose vertices follow `joint` most, and `pull` (when given) a little. */
function body(points: Point[], sanitizeNames = false): Group {
  const names = [...new Set(points.flatMap((p) => (p.pull === undefined ? [p.joint] : [p.joint, p.pull])))];
  const bones = names.map((name) => {
    const bone = new Bone();
    // The model loader drops dots from bone names and keeps the original in userData.
    bone.name = sanitizeNames ? name.replaceAll(".", "") : name;
    if (sanitizeNames) bone.userData["name"] = name;
    return bone;
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(points.flatMap((p) => p.at), 3));
  geometry.setAttribute("skinIndex", new Uint16BufferAttribute(points.flatMap((p) => [names.indexOf(p.pull ?? p.joint), names.indexOf(p.joint), 0, 0]), 4));
  geometry.setAttribute("skinWeight", new Float32BufferAttribute(points.flatMap((p) => (p.pull === undefined ? [0, 1, 0, 0] : [0.3, 0.7, 0, 0])), 4));
  const mesh = new SkinnedMesh(geometry);
  mesh.bind(new Skeleton(bones));
  const root = new Group();
  root.add(mesh, new Mesh(new BufferGeometry()));
  return root;
}

const ARMS: Point[] = [
  { joint: "lowerarm02.L", at: [0.5, 1, 0] },
  { joint: "lowerarm01.L", at: [0.4, 1.2, 0.1], pull: "upperarm01.L" },
  { joint: "lowerarm01.R", at: [-0.4, 1.2, 0.1] },
  { joint: "lowerarm02.R", at: [-0.6, 0.9, 0], pull: "wrist.R" },
  { joint: "wrist.R", at: [-0.9, 0.7, 0], pull: "lowerarm02.R" },
];
const rounded = (v: Vector3): number[] => v.toArray().map((n) => Math.round(n * 1000) / 1000);

describe("forearm framing", () => {
  it.each([false, true])("frames only the forearm on the viewer's left (loader-shortened bone names: %s)", (sanitizeNames) => {
    const found = deriveForearmFocusBounds(body(ARMS, sanitizeNames));
    expect(found.side).toBe("R");
    expect(found.matchedJointNames).toEqual(["lowerarm01.R", "lowerarm02.R"]);
    expect(found.matchedVertexCount).toBe(2);
    expect(rounded(found.box.min)).toEqual([-0.6, 0.9, 0]);
    expect(rounded(found.box.max)).toEqual([-0.4, 1.2, 0.1]);
  });

  it("follows the person when they face the other way", () => {
    const root = body(ARMS);
    root.rotation.y = Math.PI;
    expect(deriveForearmFocusBounds(root).side).toBe("L");
  });

  it("refuses a body with only one forearm", () => {
    expect(() => deriveForearmFocusBounds(body(ARMS.slice(0, 2)))).toThrow("lowerarm verts L=2 R=0");
  });
});

describe("neck framing", () => {
  const headBox = new Box3(new Vector3(-0.1, 1.5, -0.1), new Vector3(0.1, 1.8, 0.1));
  const NECK: Point[] = [
    { joint: "neck02", at: [0.05, 1.5, 0] },
    { joint: "neck01", at: [-0.05, 1.4, 0] },
  ];
  const JAW: Point = { joint: "head", at: [0, 1.55, 0.12] };
  const CROWN: Point = { joint: "head", at: [0, 1.8, 0] };

  it("frames the neck and the jaw, and leaves the top of the head out", () => {
    const found = deriveNeckCloseFocusBounds(body([...NECK, JAW, CROWN]), headBox);
    expect(found.neckJointNames).toEqual(["neck01", "neck02"]);
    expect([found.neckVertexCount, found.headVertexCount]).toEqual([2, 1]);
    expect(rounded(found.box.min)).toEqual([-0.05, 1.4, 0]);
    expect(rounded(found.box.max)).toEqual([0.05, 1.55, 0.12]);
  });

  it("refuses when the neck or the jaw is missing", () => {
    expect(() => deriveNeckCloseFocusBounds(body([JAW]), headBox)).toThrow("no neck-joint verts");
    expect(() => deriveNeckCloseFocusBounds(body([...NECK, CROWN]), headBox)).toThrow("no head-joint verts");
  });
});
