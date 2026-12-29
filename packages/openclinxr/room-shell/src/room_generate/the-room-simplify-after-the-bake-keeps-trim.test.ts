import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Document, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS, EXTMeshoptCompression } from "@gltf-transform/extensions";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { canonicalizeRoomDoors, runRoomGenerate } from "@openclinxr/room-shell";

type SimplifyReportForTest = {
  meshes: Array<{ name: string; locked: boolean; lockReason: "mesh" | "node" | null; before: number; after: number }>;
  lockedBefore: number;
  lockedAfter: number;
  simplifiedBefore: number;
  simplifiedAfter: number;
  trimReverted: string[];
  trimDiagonalDrift: Record<string, number>;
};

async function simplifyViaRun(workGlb: string): Promise<SimplifyReportForTest> {
  const result = await runRoomGenerate(
    { environmentId: "ed_bay_v1", infinigenPrompt: "exam bay", seed: 1, layoutVariant: "default" },
    { blender: "blender", workGlb, bakeAlbedo: false, bakeOcclusion: false },
  );
  return result["simplify"] as SimplifyReportForTest;
}

/**
 * Post-bake room simplify keeps architectural trim and reduces the rest.
 *
 * The simplify pass inside runRoomGenerate runs after both bakes on options.workGlb and writes
 * back to it (the UV bake needs the full mesh first). Fixture: a subdivided
 * grid mesh named "wall" (large connected surface, ratio 0.5 reduces it) plus
 * a 12-triangle box named "skirtingboard_support" (matches the trim lock
 * /skirt|casing|door|window/i). No Blender in this test: the fixture is built
 * with @gltf-transform/core document APIs, and assertions compare after
 * against before rather than hardcoding an output count.
 */

function gridPositions(size: number, segments: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(new ArrayBuffer((segments + 1) * (segments + 1) * 3 * 4));
  const step = (2 * size) / segments;
  let i = 0;
  for (let row = 0; row <= segments; row++) {
    for (let col = 0; col <= segments; col++) {
      out[i++] = -size + col * step;
      out[i++] = -size + row * step;
      out[i++] = Math.sin(col * 0.35) * Math.cos(row * 0.3) * 0.12;
    }
  }
  return out;
}

function gridIndices(segments: number): Uint32Array<ArrayBuffer> {
  const out = new Uint32Array(new ArrayBuffer(segments * segments * 6 * 4));
  let i = 0;
  for (let row = 0; row < segments; row++) {
    for (let col = 0; col < segments; col++) {
      const a = row * (segments + 1) + col;
      const b = a + 1;
      const c = a + segments + 1;
      const d = c + 1;
      out[i++] = a; out[i++] = c; out[i++] = b;
      out[i++] = b; out[i++] = c; out[i++] = d;
    }
  }
  return out;
}

const BOX_POSITIONS = new Float32Array([
  -0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5,
  -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5,
]);

const BOX_INDICES = new Uint32Array([
  0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6,
  0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2,
  2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
]);

async function buildFixtureGlb(outPath: string): Promise<void> {
  const doc = new Document();
  const buffer = doc.createBuffer();

  const wallPos = doc.createAccessor().setType("VEC3").setArray(gridPositions(2, 32));
  const wallIdx = doc.createAccessor().setType("SCALAR").setArray(gridIndices(32));
  const wallPrim = doc.createPrimitive().setAttribute("POSITION", wallPos).setIndices(wallIdx);
  const wallMesh = doc.createMesh("wall").addPrimitive(wallPrim);
  const wallNode = doc.createNode("wall_node").setMesh(wallMesh);

  const boxPos = doc.createAccessor().setType("VEC3").setArray(BOX_POSITIONS);
  const boxIdx = doc.createAccessor().setType("SCALAR").setArray(BOX_INDICES);
  const boxPrim = doc.createPrimitive().setAttribute("POSITION", boxPos).setIndices(boxIdx);
  const boxMesh = doc.createMesh("skirtingboard_support").addPrimitive(boxPrim);
  const boxNode = doc.createNode("skirting_node").setMesh(boxMesh);

  doc.createScene("fixture").addChild(wallNode).addChild(boxNode);
  for (const accessor of [wallPos, wallIdx, boxPos, boxIdx]) accessor.setBuffer(buffer);

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  await io.write(outPath, doc);
}

function meshTriangleCounts(doc: Document): Map<string, number> {
  const counts = new Map<string, number>();
  for (const mesh of doc.getRoot().listMeshes()) {
    let tris = 0;
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      if (idx) tris += idx.getCount() / 3;
    }
    counts.set(mesh.getName(), Math.round(tris));
  }
  return counts;
}

let workDir = "";

beforeAll(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), "room-simplify-"));
});

afterAll(async () => {
  if (workDir) await rm(workDir, { recursive: true, force: true });
});

function readingIo(): NodeIO {
  return new NodeIO()
    .registerExtensions([...ALL_EXTENSIONS, EXTMeshoptCompression])
    .registerDependencies({ "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder });
}

describe("the room simplify after the bake keeps trim", () => {
  it("canonicalizes duplicate exporter corners without dropping UV seams", async () => {
    const outputs: Uint8Array[] = [];
    for (const duplicate of [false, true]) {
      const doc = new Document();
      const buffer = doc.createBuffer();
      const xyz = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0];
      const uv = [0, 0, 1, 0, 0, 1, 0.5, 0.5];
      if (duplicate) { xyz.push(0, 0, 0); uv.push(0, 0); }
      const pos = doc.createAccessor().setBuffer(buffer).setType("VEC3").setArray(new Float32Array(xyz));
      const tex = doc.createAccessor().setBuffer(buffer).setType("VEC2").setArray(new Float32Array(uv));
      const idx = doc.createAccessor().setBuffer(buffer).setType("SCALAR")
        .setArray(new Uint16Array(duplicate ? [1, 2, 3, 1, 2, 4] : [0, 1, 2, 3, 1, 2]));
      const prim = doc.createPrimitive().setAttribute("POSITION", pos).setAttribute("TEXCOORD_0", tex).setIndices(idx);
      doc.createScene().addChild(doc.createNode("bedroom_0/0.door_leaf").setMesh(doc.createMesh().addPrimitive(prim)));
      canonicalizeRoomDoors(doc);
      expect(pos.getCount()).toBe(4);
      expect(idx.getCount()).toBe(6);
      outputs.push(await new NodeIO().writeBinary(doc));
    }
    expect(outputs[0]).toEqual(outputs[1]);
  });

  it("canonicalizes -0 positions to +0 (meshopt deduplicates bytes, not values)", () => {
    const doc = new Document();
    const buffer = doc.createBuffer();
    const pos = doc.createAccessor().setBuffer(buffer).setType("VEC3").setArray(new Float32Array([-0, 0, 0, 1, 0, 0, 0, 1, 0]));
    const idx = doc.createAccessor().setBuffer(buffer).setType("SCALAR").setArray(new Uint16Array([0, 1, 2]));
    const prim = doc.createPrimitive().setAttribute("POSITION", pos).setIndices(idx);
    doc.createScene().addChild(doc.createNode("bedroom_0/0.door_leaf").setMesh(doc.createMesh().addPrimitive(prim)));
    canonicalizeRoomDoors(doc);
    const values = pos.getArray() as Float32Array;
    // +0 reads back as +Infinity under 1/x; -0 would read as -Infinity.
    expect(1 / values[0]!).toBe(Infinity);
    for (const value of values) expect(Object.is(value, -0)).toBe(false);
  });

  it("door face order and cyclic vertex order cannot change simplified bytes", async () => {
    const paths = [path.join(workDir, "door-a.glb"), path.join(workDir, "door-b.glb")];
    for (const [variant, filename] of paths.entries()) {
      const doc = new Document();
      const buffer = doc.createBuffer();
      const positions = gridPositions(2, 20);
      if (variant === 1) {
        for (let i = 0; i < positions.length; i += 1) {
          if (positions[i] === 0) positions[i] = -0;
        }
      }
      const original = gridIndices(20);
      const faces = Array.from({ length: original.length / 3 }, (_,i) => Array.from(original.slice(i * 3, i * 3 + 3)));
      if (variant === 1) faces.reverse();
      const indices = new Uint32Array(faces.flatMap((face) => variant === 0 ? face : [face[1]!, face[2]!, face[0]!]));
      const pos = doc.createAccessor().setBuffer(buffer).setType("VEC3").setArray(positions);
      const idx = doc.createAccessor().setBuffer(buffer).setType("SCALAR").setArray(indices);
      const prim = doc.createPrimitive().setAttribute("POSITION", pos).setIndices(idx);
      const mesh = doc.createMesh("door").addPrimitive(prim);
      doc.createScene().addChild(doc.createNode("bedroom_0/0.door_leaf").setMesh(mesh));
      await new NodeIO().write(filename, doc);
      await simplifyViaRun(filename);
    }
    expect(await readFile(paths[0]!)).toEqual(await readFile(paths[1]!));
  });

  it("(1) skirting triangle count is unchanged and wall triangle count is lower", async () => {
    const glbPath = path.join(workDir, "fixture.glb");
    await buildFixtureGlb(glbPath);

    const before = meshTriangleCounts(await readingIo().read(glbPath));
    const wallBefore = before.get("wall") ?? 0;
    const skirtingBefore = before.get("skirtingboard_support") ?? 0;
    expect(wallBefore).toBeGreaterThan(0);
    expect(skirtingBefore).toBe(BOX_INDICES.length / 3);

    const report = await simplifyViaRun(glbPath);

    const after = meshTriangleCounts(await readingIo().read(glbPath));
    expect(after.get("skirtingboard_support")).toBe(skirtingBefore);
    expect(after.get("wall") ?? 0).toBeLessThan(wallBefore);

    const skirting = report.meshes.find((row) => row.name === "skirtingboard_support");
    const wall = report.meshes.find((row) => row.name === "wall");
    expect(skirting?.locked).toBe(true);
    expect(skirting?.before).toBe(skirtingBefore);
    expect(skirting?.after).toBe(skirtingBefore);
    expect(wall?.locked).toBe(false);
    expect(wall?.before).toBe(wallBefore);
    expect(report.lockedBefore).toBe(skirtingBefore);
    expect(report.lockedAfter).toBe(skirtingBefore);
    expect(report.simplifiedBefore).toBe(wallBefore);
    expect(report.simplifiedAfter).toBe(after.get("wall"));
    expect(report.trimReverted).toEqual([]);
  });

  it("(2) a dense coplanar skirting grid loses triangles within 1% of its AABB", async () => {
    const glbPath = path.join(workDir, "trim-grid.glb");
    const doc = new Document();
    const buffer = doc.createBuffer();
    const pos = doc.createAccessor().setType("VEC3").setArray(gridPositions(3, 24));
    const idx = doc.createAccessor().setType("SCALAR").setArray(gridIndices(24));
    const prim = doc.createPrimitive().setAttribute("POSITION", pos).setIndices(idx);
    const mesh = doc.createMesh("skirtingboard_support").addPrimitive(prim);
    const node = doc.createNode("skirtingboard_support").setMesh(mesh);
    doc.createScene("trim").addChild(node);
    for (const accessor of [pos, idx]) accessor.setBuffer(buffer);
    await new NodeIO().registerExtensions(ALL_EXTENSIONS).write(glbPath, doc);

    const before = meshTriangleCounts(await readingIo().read(glbPath));
    const trimBefore = before.get("skirtingboard_support") ?? 0;
    expect(trimBefore).toBeGreaterThan(200);

    const report = await simplifyViaRun(glbPath);

    const after = meshTriangleCounts(await readingIo().read(glbPath));
    const trimAfter = after.get("skirtingboard_support") ?? 0;
    expect(trimAfter).toBeLessThan(trimBefore);

    const row = report.meshes.find((entry) => entry.name === "skirtingboard_support");
    expect(row?.locked).toBe(true);
    // Exact lock reason in the simplify report (was a direct trimLockReason
    // call when the helper was unpublished): the mesh name itself locks.
    expect(row?.lockReason).toBe("mesh");
    expect(row?.before).toBe(trimBefore);
    expect(row?.after).toBe(trimAfter);
    expect(report.lockedBefore).toBe(trimBefore);
    expect(report.lockedAfter).toBe(trimAfter);
    expect(report.trimReverted).toEqual([]);
    expect(report.trimDiagonalDrift["skirtingboard_support"] ?? 1).toBeLessThan(0.01);
  });

  it("trim lock reasons in the simplify report are exact: mesh name, node name, neither", async () => {
    const glbPath = path.join(workDir, "lock-reasons.glb");
    const doc = new Document();
    const buffer = doc.createBuffer();
    const scene = doc.createScene("locks");
    // [mesh name, node name, expected reason] — one mesh per TRIM_LOCK_RE
    // alternative on the mesh side, one node-only lock, one unlocked mesh,
    // and an uppercase name for the case-insensitive flag.
    const cases: Array<[string, string, "mesh" | "node" | null]> = [
      ["skirtingboard_support", "plain_a", "mesh"],
      ["casing_trim", "plain_b", "mesh"],
      ["door_panel_mesh", "plain_c", "mesh"],
      ["window_frame_mesh", "plain_d", "mesh"],
      ["SKIRTINGBOARD_UPPER", "plain_e", "mesh"],
      ["plain_mesh_f", "skirting_node_f", "node"],
      ["wall_g", "plain_g", null],
    ];
    for (const [meshName, nodeName] of cases) {
      const pos = doc.createAccessor().setBuffer(buffer).setType("VEC3").setArray(gridPositions(1, 8));
      const idx = doc.createAccessor().setBuffer(buffer).setType("SCALAR").setArray(gridIndices(8));
      const prim = doc.createPrimitive().setAttribute("POSITION", pos).setIndices(idx);
      const mesh = doc.createMesh(meshName).addPrimitive(prim);
      scene.addChild(doc.createNode(nodeName).setMesh(mesh));
    }
    await new NodeIO().registerExtensions(ALL_EXTENSIONS).write(glbPath, doc);

    const report = await simplifyViaRun(glbPath);
    const trisBefore = 8 * 8 * 2;
    for (const [meshName, , reason] of cases) {
      const row = report.meshes.find((entry) => entry.name === meshName);
      expect(row?.lockReason, meshName).toBe(reason);
      expect(row?.locked, meshName).toBe(reason !== null);
      expect(row?.before, meshName).toBe(trisBefore);
      expect(row!.after, meshName).toBeLessThanOrEqual(trisBefore);
    }
    const lockedMeshes = cases.filter(([, , reason]) => reason !== null);
    expect(report.meshes.filter((row) => row.locked).map((row) => row.name).sort()).toEqual(
      lockedMeshes.map(([name]) => name).sort(),
    );
    expect(report.lockedBefore).toBe(lockedMeshes.length * trisBefore);
  });
});
