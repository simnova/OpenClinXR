/**
 * ship-superset.test.ts — loss-class REDs plus identical/declared-decimate
 * GREENs for the ship-superset gate. Fixtures are synthetic GLB buffers
 * built in-test (no store files). Fixture values are illustrative: tiny
 * synthetic counts stand in for real Kevin magnitudes; the gate logic is
 * what is under test, not the numbers. Every accessor is placed into a
 * BIN-backed bufferView (F8: the BIN chunk is referenced, never bare), so
 * payload-byte and layout-redirect mutations are exercised, not vacuous.
 * New REDs cover the F1-F5+F7 hardening plus the r2 F3/F4 set: R1
 * duplicate/empty animation names (exit-2 throw), R2 retargeted channels,
 * R3 flipped BIN bytes, R4 dropped morph targets, R5 redirected layouts.
 * The r3 F3/F4 set adds: repointed channel at a string-identical-layout
 * sampler with diverged keyframe bytes, changed keyframe output bytes,
 * sparse values without a base bufferView, and a removed candidate BIN
 * (refused, never skipped).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { historyBytes } from "../../asset-store/history-bytes";
import {
  findLosses,
  type GltfAccessor,
  type GltfAnimation,
  type GltfBufferView,
  type GltfRoot,
  readGlb,
} from "./ship-superset";

const TOOL = "tools/openclinxr/asset-pipeline/humanoid-chain/ship-superset.ts";
const TEETH = "openclinxr_fitted_teeth_mpfb_peds_nurse_kevin_mesh";

function glbBytes(gltf: GltfRoot, bin: Buffer): Buffer {
  const encoded = Buffer.from(JSON.stringify(gltf), "utf8");
  const pad = (4 - (encoded.length % 4)) % 4;
  const json = Buffer.concat([encoded, Buffer.alloc(pad, 0x20)]);
  const binPad = (4 - (bin.length % 4)) % 4;
  const binPadded = Buffer.concat([bin, Buffer.alloc(binPad, 0)]);
  const header = Buffer.alloc(20);
  header.write("glTF", 0, "binary");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + json.length + 8 + binPadded.length, 8);
  header.writeUInt32LE(json.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binPadded.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, json, binHeader, binPadded]);
}

const CT_SIZE: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_N: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

function elemSize(acc: GltfAccessor): number {
  const cs = typeof acc.componentType === "number" ? (CT_SIZE[acc.componentType] ?? 0) : 0;
  const tn = typeof acc.type === "string" ? (TYPE_N[acc.type] ?? 0) : 0;
  return cs * tn;
}

/** Append shared sampler time/value accessors and point every animation
 * sampler at them, so mesh-count mutations never alias sampler I/O (as in
 * real glTF, where sampler inputs/outputs are dedicated time/value tracks). */
function pinSamplers(gltf: GltfRoot): void {
  const accs = gltf.accessors ?? [];
  const timeIdx = accs.length;
  accs.push({ count: 9, componentType: 5123, type: "SCALAR" });
  accs.push({ count: 9, componentType: 5126, type: "VEC3" });
  gltf.accessors = accs;
  for (const clip of gltf.animations ?? []) {
    for (const s of clip.samplers ?? []) {
      s.input = timeIdx;
      s.output = timeIdx + 1;
    }
  }
}

/** Place every accessor into its own sequential BIN-backed bufferView. */
function autoViews(gltf: GltfRoot): void {
  const accs = gltf.accessors ?? [];
  const views: GltfBufferView[] = [];
  let off = 0;
  for (const acc of accs) {
    acc.bufferView = views.length;
    acc.byteOffset = 0;
    const len = (typeof acc.count === "number" ? acc.count : 0) * Math.max(1, elemSize(acc));
    views.push({ byteOffset: off, byteLength: len });
    off += len;
  }
  gltf.bufferViews = views;
}

/** Append an accessor with its own trailing bufferView; returns its index. */
function addAccessor(gltf: GltfRoot, acc: GltfAccessor): number {
  const accs = gltf.accessors ?? [];
  const views = gltf.bufferViews ?? [];
  let off = 0;
  for (const v of views) off = Math.max(off, (v.byteOffset ?? 0) + (v.byteLength ?? 0));
  const len = (typeof acc.count === "number" ? acc.count : 0) * Math.max(1, elemSize(acc));
  const idx = accs.length;
  accs.push({ ...acc, bufferView: views.length, byteOffset: 0 });
  views.push({ byteOffset: off, byteLength: len });
  gltf.accessors = accs;
  gltf.bufferViews = views;
  return idx;
}

/** Fill BIN covering every bufferView end, using vertex zero for mesh indices. */
function sizedBin(gltf: GltfRoot, fill: number): Buffer {
  const views = gltf.bufferViews ?? [];
  let end = 0;
  for (const view of views) end = Math.max(end, (view.byteOffset ?? 0) + (view.byteLength ?? 0));
  const bin = Buffer.alloc(Math.max(end, 1), fill);
  for (const entry of gltf.meshes ?? []) {
    for (const primitive of entry.primitives ?? []) {
      if (primitive.indices === undefined) continue;
      const accessor = gltf.accessors?.[primitive.indices];
      if (accessor?.bufferView === undefined) continue;
      const view = views[accessor.bufferView];
      if (view === undefined) continue;
      const start = view.byteOffset ?? 0;
      bin.fill(0, start, start + (view.byteLength ?? 0));
    }
  }
  return bin;
}

/** Standard indexed mesh: TRIANGLES by default, POSITION + indices accessors. */
function mesh(
  name: string,
  tris: number,
  accessorBase: number,
  mode = 4,
): { mesh: { name: string; primitives: Array<{ indices: number; mode: number; attributes: Record<string, number> }> }; accessors: GltfAccessor[] } {
  const idxCount = mode === 4 ? tris * 3 : tris + 2;
  return {
    mesh: { name, primitives: [{ indices: accessorBase, mode, attributes: { POSITION: accessorBase + 1 } }] },
    accessors: [
      { count: idxCount, componentType: 5123, type: "SCALAR" },
      { count: Math.max(tris, 1), componentType: 5126, type: "VEC3" },
    ],
  };
}

/** Non-indexed mesh: tri count comes from the POSITION accessor. */
function nonIndexedMesh(
  name: string,
  tris: number,
): { mesh: { name: string; primitives: Array<{ attributes: Record<string, number> }> }; accessors: GltfAccessor[] } {
  return {
    mesh: { name, primitives: [{ attributes: { POSITION: 0 } }] },
    accessors: [{ count: tris * 3, componentType: 5126, type: "VEC3" }],
  };
}

function anims(names: string[]): GltfAnimation[] {
  return names.map((name) => ({
    name,
    channels: [{ sampler: 0, target: { node: 0, path: "rotation" } }],
    samplers: [{ input: 0, output: 1 }],
  }));
}

const ANIM_NAMES = ["ClinicalIdleConversation", "ClinicalExpressionMicroTransition", "openclinxr_retarget_walk_source"];

function pair(over: { main?: Partial<GltfRoot>; cand?: Partial<GltfRoot> }): { main: GltfRoot; cand: GltfRoot } {
  const teeth = mesh(TEETH, 4627, 0);
  const base: GltfRoot = {
    asset: { copyright: "Contains WojackOWL, Medical Scrubs Kit, CC-BY", extras: { kevinChain: 1 } },
    accessors: teeth.accessors,
    meshes: [teeth.mesh],
    animations: anims(ANIM_NAMES),
  };
  const main: GltfRoot = JSON.parse(JSON.stringify({ ...base, ...over.main })) as GltfRoot;
  const cand: GltfRoot = JSON.parse(JSON.stringify({ ...base, ...over.cand })) as GltfRoot;
  pinSamplers(main);
  pinSamplers(cand);
  autoViews(main);
  autoViews(cand);
  return { main, cand };
}

/** Kevin as the S9 chain shipped him (d4613722a, ad61615d1108): the gate's known-good candidate. The live GLB
 * moved on at item 18z87 (face-locked body primitive 0, a rise this triangle-multiset gate counts as loss). */
function s9KevinPath(): string {
  const path = join(mkdtempSync(join(tmpdir(), "superset-s9-")), "kevin-s9.glb");
  writeFileSync(path, execFileSync("git", ["show", "d4613722a:apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.glb"], {
    maxBuffer: 512 * 1024 * 1024,
  }));
  return path;
}

function runCli(
  main: GltfRoot,
  cand: GltfRoot,
  extraArgs: string[] = [],
  bins?: { main: Buffer; cand: Buffer },
): { code: number; out: string; err: string } {
  const dir = mkdtempSync(join(tmpdir(), "superset-test-"));
  const mainPath = join(dir, "main.glb");
  const candPath = join(dir, "cand.glb");
  writeFileSync(mainPath, glbBytes(main, bins?.main ?? sizedBin(main, 0)));
  writeFileSync(candPath, glbBytes(cand, bins?.cand ?? sizedBin(cand, 0)));
  try {
    const out = execFileSync("pnpm", ["exec", "tsx", TOOL, "--main", mainPath, "--candidate", candPath, ...extraArgs], {
      encoding: "utf8",
    });
    return { code: 0, out, err: "" };
  } catch (e) {
    const err = e as { status?: number; stdout?: unknown; stderr?: unknown };
    return { code: err.status ?? 99, out: String(err.stdout ?? ""), err: String(err.stderr ?? "") };
  }
}

/** sha256 of the kevin pre-image at b9492ebb8 (stripped from history; served from the asset store). */
const KEVIN_PRE_IMAGE_SHA256 = "4049295125a11dc398457701dfe3a55c8fd47d784dfeaed99e5e3e3ba3b92c72";

describe("ship-superset loss classes", () => {
  it("RED dropped animation names the clip", () => {
    const { main, cand } = pair({ cand: { animations: [{ name: "ClinicalIdleConversation" }] } });
    const losses = findLosses(main, cand, new Set());
    expect(losses.filter((l) => l.includes("ClinicalExpressionMicroTransition"))).toHaveLength(1);
    expect(losses.filter((l) => l.includes("openclinxr_retarget_walk_source"))).toHaveLength(1);
    const cli = runCli(main, cand);
    expect(cli.code).toBe(1);
    expect(cli.out).toContain("ClinicalExpressionMicroTransition");
  });

  it("RED tri change on an undeclared mesh names the mesh", () => {
    const big = mesh(TEETH, 7120, 0);
    const { main, cand } = pair({ cand: { accessors: big.accessors, meshes: [big.mesh] } });
    const losses = findLosses(main, cand, new Set());
    expect(losses.filter((l) => l.includes("mesh tri mismatch") && l.includes(TEETH))).toHaveLength(1);
    expect(losses[0]).toContain("4627");
    expect(losses[0]).toContain("7120");
    expect(runCli(main, cand).code).toBe(1);
  });

  it("RED missing copyright names copyright", () => {
    const { main, cand } = pair({ cand: { asset: { extras: { kevinChain: 1 } } } });
    const losses = findLosses(main, cand, new Set());
    expect(losses.some((l) => l.includes("asset.copyright"))).toBe(true);
    const cli = runCli(main, cand);
    expect(cli.code).toBe(1);
    expect(cli.out).toContain("asset.copyright");
  });

  it("RED missing extras key names the key", () => {
    const { main, cand } = pair({ cand: { asset: { copyright: "Contains WojackOWL, Medical Scrubs Kit, CC-BY", extras: {} } } });
    const losses = findLosses(main, cand, new Set());
    expect(losses).toHaveLength(1);
    expect(losses[0]).toContain("kevinChain");
    expect(runCli(main, cand).code).toBe(1);
  });

  it("GREEN identical pair", () => {
    const { main, cand } = pair({});
    expect(findLosses(main, cand, new Set())).toEqual([]);
    const cli = runCli(main, cand);
    expect(cli.code).toBe(0);
    expect(cli.out).toContain("OK");
  });

  it("GREEN declared-decimate tri drop", () => {
    const big = mesh(TEETH, 7120, 0);
    const { main, cand } = pair({
      main: { accessors: big.accessors, meshes: [big.mesh] },
    });
    const decimated = new Set([TEETH]);
    expect(findLosses(main, cand, decimated)).toEqual([]);
    const cli = runCli(main, cand, ["--decimated-mesh", TEETH]);
    expect(cli.code).toBe(0);
  });

  it("RED declared-decimate tri rise", () => {
    const small = mesh(TEETH, 3000, 0);
    const big = mesh(TEETH, 4627, 0);
    const base2 = pair({
      main: { accessors: small.accessors, meshes: [small.mesh] },
      cand: { accessors: big.accessors, meshes: [big.mesh] },
    });
    const decimated = new Set([TEETH]);
    const losses = findLosses(base2.main, base2.cand, decimated);
    expect(losses).toHaveLength(1);
    expect(losses[0]).toContain("rises");
    const cli = runCli(base2.main, base2.cand, ["--decimated-mesh", TEETH]);
    expect(cli.code).toBe(1);
    expect(cli.out).toContain("rises");
  });

  it("RED non-indexed tri drop counts POSITION vertices", () => {
    const dropped = nonIndexedMesh(TEETH, 2);
    const { main, cand } = pair({
      main: { accessors: nonIndexedMesh(TEETH, 3).accessors, meshes: [nonIndexedMesh(TEETH, 3).mesh] },
      cand: { accessors: dropped.accessors, meshes: [dropped.mesh] },
    });
    const losses = findLosses(main, cand, new Set());
    const tri = losses.filter((l) => l.includes("mesh tri mismatch") && l.includes(TEETH));
    expect(tri).toHaveLength(1);
    expect(tri[0]).toContain("mainTris=3");
    expect(tri[0]).toContain("candidateTris=2");
    expect(runCli(main, cand).code).toBe(1);
  });

  it("RED strip primitive counts n-2 not n/3", () => {
    const strip = mesh(TEETH, 4, 0, 5);
    const flatAccessors: GltfAccessor[] = [
      { count: 6, componentType: 5123, type: "SCALAR" },
      { count: 4, componentType: 5126, type: "VEC3" },
    ];
    const { main, cand } = pair({
      main: { accessors: strip.accessors, meshes: [strip.mesh] },
      cand: {
        accessors: flatAccessors,
        meshes: [{ name: TEETH, primitives: [{ indices: 0, mode: 4, attributes: { POSITION: 1 } }] }],
      },
    });
    const losses = findLosses(main, cand, new Set());
    const tri = losses.filter((l) => l.includes("mesh tri mismatch") && l.includes(TEETH));
    expect(tri).toHaveLength(1);
    expect(tri[0]).toContain("mainTris=4");
    expect(tri[0]).toContain("candidateTris=2");
    const cli = runCli(main, cand);
    expect(cli.code).toBe(2);
    expect(cli.err).toContain(`ship-superset R3: mesh "${TEETH}" primitive 0 has unsupported mode 5`);
  });

  it("EXIT2 duplicate mesh name exits 2 naming the name", () => {
    const teeth = mesh(TEETH, 4627, 0);
    const dup = mesh(TEETH, 100, 2);
    const { main } = pair({});
    const cand: GltfRoot = {
      ...JSON.parse(JSON.stringify(pair({}).cand)) as GltfRoot,
      accessors: [...teeth.accessors, ...dup.accessors],
      meshes: [teeth.mesh, dup.mesh],
    };
    const cli = runCli(main, cand);
    expect(cli.code).toBe(2);
    expect(cli.err).toContain(TEETH);
  });

  it("RED missing mesh names the mesh", () => {
    const extra = mesh("openclinxr_extra_kevin_mesh", 100, 2);
    const { main, cand } = pair({});
    const mainPlus: GltfRoot = {
      ...main,
      accessors: [...(main.accessors ?? []), ...extra.accessors],
      meshes: [...(main.meshes ?? []), extra.mesh],
    };
    const losses = findLosses(mainPlus, cand, new Set());
    expect(losses).toContain("mesh missing in candidate: openclinxr_extra_kevin_mesh");
    const cli = runCli(mainPlus, cand);
    expect(cli.code).toBe(1);
    expect(cli.out).toContain("mesh missing in candidate: openclinxr_extra_kevin_mesh");
  });

  it("RED zero-channel animation names the clip", () => {
    const { main, cand } = pair({
      cand: {
        animations: [
          ...anims(["ClinicalIdleConversation"]).map((a) => ({ ...a, channels: [], samplers: [] })),
          ...anims(["ClinicalExpressionMicroTransition", "openclinxr_retarget_walk_source"]),
        ],
      },
    });
    const losses = findLosses(main, cand, new Set());
    expect(losses).toContain("animation has no channels in candidate: ClinicalIdleConversation");
    const cli = runCli(main, cand);
    expect(cli.code).toBe(1);
    expect(cli.out).toContain("animation has no channels in candidate: ClinicalIdleConversation");
  });

  it("RED structure change names the mesh", () => {
    const changed = mesh(TEETH, 4627, 0);
    changed.accessors.push({ count: 5, componentType: 5126, type: "VEC3" });
    (changed.mesh.primitives[0] as { attributes: Record<string, number> }).attributes = {
      POSITION: 1,
      NORMAL: 2,
    };
    const { main, cand } = pair({
      cand: { accessors: changed.accessors, meshes: [changed.mesh] },
    });
    const losses = findLosses(main, cand, new Set());
    const struct = losses.filter((l) => l.includes("mesh structure mismatch") && l.includes(TEETH));
    expect(struct.length).toBeGreaterThan(0);
    expect(struct.some((l) => l.includes("NORMAL"))).toBe(true);
    expect(losses.some((l) => l.includes("mesh tri mismatch"))).toBe(false);
    expect(runCli(main, cand).code).toBe(1);
  });

  it("RED empty candidate copyright with empty main names copyright", () => {
    const { main, cand } = pair({
      main: { asset: { copyright: "", extras: { kevinChain: 1 } } },
      cand: { asset: { copyright: "", extras: { kevinChain: 1 } } },
    });
    const losses = findLosses(main, cand, new Set());
    expect(losses.some((l) => l.includes("asset.copyright missing in candidate"))).toBe(true);
    const cli = runCli(main, cand);
    expect(cli.code).toBe(1);
    expect(cli.out).toContain("asset.copyright");
  });

  it("RED inherited extras key names the key", () => {
    const { main, cand } = pair({
      main: { asset: { copyright: "Contains WojackOWL, Medical Scrubs Kit, CC-BY", extras: { kevinChain: 1, toString: 1 } } },
    });
    const losses = findLosses(main, cand, new Set());
    expect(losses).toContain("asset.extras key missing in candidate: toString");
    const cli = runCli(main, cand);
    expect(cli.code).toBe(1);
    expect(cli.out).toContain("asset.extras key missing in candidate: toString");
  });

  it("RED R1 duplicate animation name is rejected in either file", () => {
    const { main, cand } = pair({});
    cand.animations = [...(cand.animations ?? []), ...anims(["ClinicalIdleConversation"])];
    expect(() => findLosses(main, cand, new Set())).toThrow(/duplicate animation name/);
    const flipped = pair({});
    flipped.main.animations = [...(flipped.main.animations ?? []), ...anims(["ClinicalIdleConversation"])];
    expect(() => findLosses(flipped.main, flipped.cand, new Set())).toThrow(/duplicate animation name/);
  });

  it("RED R1 empty animation name is rejected", () => {
    const { main, cand } = pair({});
    cand.animations = [
      ...(cand.animations ?? []),
      { name: "", channels: [{ sampler: 0, target: { node: 0, path: "rotation" } }], samplers: [{ input: 0, output: 1 }] },
    ];
    expect(() => findLosses(main, cand, new Set())).toThrow(/empty animation name/);
  });

  it("RED R2 retargeted animation channel is refused", () => {
    const moved = pair({});
    const ch0 = moved.cand.animations?.[0]?.channels?.[0];
    if (ch0 === undefined || ch0.target === undefined) throw new Error("fixture broken: missing channel target");
    ch0.target = { node: 99, path: "rotation" };
    const movedLosses = findLosses(moved.main, moved.cand, new Set());
    expect(
      movedLosses.some(
        (l) => l.includes("ClinicalIdleConversation") && l.includes("channel 0") && l.includes("target"),
      ),
    ).toBe(true);
    const pathed = pair({});
    const ch1 = pathed.cand.animations?.[0]?.channels?.[0];
    if (ch1 === undefined || ch1.target === undefined) throw new Error("fixture broken: missing channel target");
    ch1.target = { node: 0, path: "translation" };
    const pathedLosses = findLosses(pathed.main, pathed.cand, new Set());
    expect(
      pathedLosses.some(
        (l) => l.includes("ClinicalIdleConversation") && l.includes("channel 0") && l.includes("target"),
      ),
    ).toBe(true);
  });

  it("RED R3 changed BIN bytes under an identical accessor are refused", () => {
    const { main, cand } = pair({});
    const mainBin = sizedBin(main, 0xa5);
    const candBin = Buffer.from(mainBin);
    const pos = (cand.accessors ?? [])[1];
    if (pos === undefined) throw new Error("fixture broken: missing POSITION accessor");
    const view = (cand.bufferViews ?? [])[pos.bufferView ?? -1];
    const start = (view?.byteOffset ?? 0) + (pos.byteOffset ?? 0);
    const len = (typeof pos.count === "number" ? pos.count : 0) * 12;
    candBin[start + 5] ^= 0xff;
    const losses = findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin });
    const expected = createHash("sha256").update(candBin.subarray(start, start + len)).digest("hex");
    expect(losses.some((l) => l.includes("bytes mismatch") && l.includes(TEETH) && l.includes(expected))).toBe(true);
  });

  it("RED R4 dropped morph target is refused", () => {
    const { main, cand } = pair({});
    const t0 = addAccessor(main, { count: 4627, componentType: 5126, type: "VEC3" });
    const t1 = addAccessor(main, { count: 4627, componentType: 5126, type: "VEC3" });
    const prim = main.meshes?.[0]?.primitives?.[0];
    if (prim === undefined) throw new Error("fixture broken: missing primitive");
    prim.targets = [{ POSITION: t0 }, { POSITION: t1 }];
    const losses = findLosses(main, cand, new Set(), {
      main: sizedBin(main, 0xa5),
      candidate: sizedBin(cand, 0xa5),
    });
    expect(losses.some((l) => l.includes("morph") && l.includes(TEETH))).toBe(true);
  });

  it("RED R5 redirected accessor layout is refused", () => {
    const moved = pair({});
    const maccs = moved.cand.accessors ?? [];
    const first = maccs[0];
    if (first === undefined) throw new Error("fixture broken: missing indices accessor");
    const decoy = addAccessor(moved.cand, { count: 13881, componentType: 5123, type: "SCALAR" });
    const decoyView = (moved.cand.accessors ?? [])[decoy]?.bufferView;
    if (decoyView === undefined) throw new Error("fixture broken: missing decoy view");
    const movedBin = sizedBin(moved.cand, 0xa5);
    maccs[0] = { ...first, bufferView: decoyView };
    const indexLayoutLoss = `mesh structure mismatch: ${TEETH} primitive 0 indices`;
    expect(findLosses(moved.main, moved.cand, new Set())).toEqual([expect.stringContaining(indexLayoutLoss)]);
    const movedLosses = findLosses(moved.main, moved.cand, new Set(), {
      main: sizedBin(moved.main, 0xa5),
      candidate: movedBin,
    });
    const indexPayloadLoss = `mesh structure mismatch: ${TEETH} unsupported index layout: candidate`;
    expect(movedLosses).toEqual([expect.stringContaining(indexPayloadLoss)]);
    const shifted = pair({});
    const saccs = shifted.cand.accessors ?? [];
    const sfirst = saccs[0];
    if (sfirst === undefined) throw new Error("fixture broken: missing indices accessor");
    saccs[0] = { ...sfirst, byteOffset: 4 };
    expect(findLosses(shifted.main, shifted.cand, new Set())).toEqual([expect.stringContaining(indexLayoutLoss)]);
    const shiftedLosses = findLosses(shifted.main, shifted.cand, new Set(), {
      main: sizedBin(shifted.main, 0xa5),
      candidate: sizedBin(shifted.cand, 0xa5),
    });
    expect(shiftedLosses).toEqual([expect.stringContaining(indexPayloadLoss)]);
  });

  it("RED F3 keyframe byte change on a shared view behind a same-layout sampler is refused (sampler-index repoint alone: KCG-SUPERSET-RESIDUALS)", () => {
    const { main, cand } = pair({});
    // Decoy sampler I/O: fresh accessor indices sharing the original
    // bufferViews/offsets, so every layout string is identical and only the
    // resolved payload differs.
    const mainTime = (main.accessors ?? [])[(main.animations?.[0]?.samplers?.[0]?.input ?? -1)];
    const mainVal = (main.accessors ?? [])[(main.animations?.[0]?.samplers?.[0]?.output ?? -1)];
    if (mainTime === undefined || mainVal === undefined) throw new Error("fixture broken: missing sampler I/O");
    const accs = cand.accessors ?? [];
    const timeIdx = accs.length;
    accs.push({ ...JSON.parse(JSON.stringify(mainTime)) as GltfAccessor });
    accs.push({ ...JSON.parse(JSON.stringify(mainVal)) as GltfAccessor });
    cand.accessors = accs;
    const samplers = cand.animations?.[0]?.samplers ?? [];
    samplers.push({ input: timeIdx, output: timeIdx + 1 });
    const ch = cand.animations?.[0]?.channels?.[0];
    if (ch === undefined) throw new Error("fixture broken: missing channel");
    ch.sampler = samplers.length - 1;
    const mainBin = sizedBin(main, 0xa5);
    const candBin = sizedBin(cand, 0xa5);
    // Diverge only the decoy output bytes; every mesh byte stays identical.
    const decoyOut = accs[timeIdx + 1] as GltfAccessor;
    const decoyView = (cand.bufferViews ?? [])[decoyOut.bufferView ?? -1];
    candBin[(decoyView?.byteOffset ?? 0) + (decoyOut.byteOffset ?? 0) + 3] ^= 0xff;
    const losses = findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin });
    expect(
      losses.some(
        (l) =>
          l.includes("sampler bytes mismatch") &&
          l.includes("ClinicalIdleConversation") &&
          l.includes("channel 0") &&
          l.includes("output"),
      ),
    ).toBe(true);
  });

  it("RED F3 changed keyframe output bytes are refused", () => {
    const { main, cand } = pair({});
    const mainBin = sizedBin(main, 0xa5);
    const candBin = Buffer.from(mainBin);
    const outIdx = main.animations?.[0]?.samplers?.[0]?.output;
    const out = (cand.accessors ?? [])[outIdx ?? -1];
    if (out === undefined) throw new Error("fixture broken: missing sampler output");
    const view = (cand.bufferViews ?? [])[out.bufferView ?? -1];
    candBin[(view?.byteOffset ?? 0) + (out.byteOffset ?? 0) + 5] ^= 0xff;
    const losses = findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin });
    expect(
      losses.some(
        (l) =>
          l.includes("sampler bytes mismatch") &&
          l.includes("ClinicalIdleConversation") &&
          l.includes("channel 0") &&
          l.includes("output"),
      ),
    ).toBe(true);
  });

  it("RED F4 sparse values without a base bufferView are refused", () => {
    const addSparseTarget = (gltf: GltfRoot): void => {
      const views = gltf.bufferViews ?? [];
      let off = 0;
      for (const v of views) off = Math.max(off, (v.byteOffset ?? 0) + (v.byteLength ?? 0));
      const idxView = views.length;
      views.push({ byteOffset: off, byteLength: 4 });
      const valView = views.length;
      views.push({ byteOffset: off + 4, byteLength: 24 });
      gltf.bufferViews = views;
      const accs = gltf.accessors ?? [];
      const sparseIdx = accs.length;
      accs.push({
        count: 4,
        componentType: 5126,
        type: "VEC3",
        sparse: {
          count: 2,
          indices: { bufferView: idxView, byteOffset: 0, componentType: 5123 },
          values: { bufferView: valView, byteOffset: 0 },
        },
      });
      gltf.accessors = accs;
      const prim = gltf.meshes?.[0]?.primitives?.[0];
      if (prim === undefined) throw new Error("fixture broken: missing primitive");
      prim.targets = [{ POSITION: sparseIdx }];
    };
    const { main, cand } = pair({});
    addSparseTarget(main);
    addSparseTarget(cand);
    const mainBin = sizedBin(main, 0xa5);
    const candBin = Buffer.from(mainBin);
    // Diverge only the sparse values bytes (base is zeros on both sides).
    const valView = (cand.bufferViews ?? [])[(cand.bufferViews ?? []).length - 1];
    candBin[(valView?.byteOffset ?? 0) + 7] ^= 0xff;
    const losses = findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin });
    expect(losses.some((l) => l.includes("bytes mismatch") && l.includes(TEETH) && l.includes("target 0"))).toBe(true);
  });

  it("RED F4 removed candidate BIN is refused, not skipped", () => {
    const { main, cand } = pair({});
    const losses = findLosses(main, cand, new Set(), { main: sizedBin(main, 0xa5) });
    expect(losses.some((l) => l.includes("BIN missing") && l.includes(TEETH))).toBe(true);
  });

  it("GREEN material-only change passes", () => {
    const { main, cand } = pair({});
    main.materials = [{ name: "skin", pbrMetallicRoughness: { baseColorFactor: [1, 0.82, 0.71, 1] } }];
    cand.materials = [{ name: "skin", pbrMetallicRoughness: { baseColorFactor: [0.93, 0.55, 0.42, 1] } }];
    expect(
      findLosses(main, cand, new Set(), { main: sizedBin(main, 7), candidate: sizedBin(cand, 7) }),
    ).toEqual([]);
  });
});

const MULTISET_MESH = "openclinxr_multiset_probe_mesh";

/** Kevin-change-class fixture: 4 distinct POSITION verts shared by both
 * sides, so triangle keys resolve from real BIN bytes; candidate
 * repartitions the same triangles across fresh prims. Per-prim `attrs`
 * (default ["POSITION"]) and `targets` (default 0) ride on the shared
 * POSITION accessor, so attribute-set / morph-count gates can be planted
 * without disturbing payload-byte equality. */
function multisetPair(
  candPrims: Array<{ tris: number[][]; material: number; attrs?: string[]; targets?: number }>,
  mainPrims?: Array<{ tris: number[][]; material: number; attrs?: string[]; targets?: number }>,
  materialNames?: string[],
): {
  main: GltfRoot;
  cand: GltfRoot;
  mainBin: Buffer;
  candBin: Buffer;
} {
  const posData = Buffer.alloc(4 * 12);
  const verts = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [1, 1, 1],
  ];
  verts.forEach((v, i) => {
    v.forEach((c, j) => {
      posData.writeFloatLE(c, i * 12 + j * 4);
    });
  });
  const mkGltf = (prims: Array<{ tris: number[][]; material: number; attrs?: string[]; targets?: number }>): { gltf: GltfRoot; bin: Buffer } => {
    const gltf: GltfRoot = {
      asset: { copyright: "Contains WojackOWL, Medical Scrubs Kit, CC-BY", extras: { kevinChain: 1 } },
      accessors: [],
      meshes: [],
      animations: anims(ANIM_NAMES),
    };
    // Pin sampler I/O FIRST so later per-prim accessors never shift the
    // sampler indices (both sides keep identical sampler layouts).
    pinSamplers(gltf);
    const accs = gltf.accessors as GltfAccessor[];
    const views: GltfBufferView[] = [];
    const parts: Buffer[] = [];
    let off = 0;
    const pushAcc = (idx: number, data: Buffer): void => {
      const a = accs[idx] as GltfAccessor;
      a.bufferView = views.length;
      a.byteOffset = 0;
      views.push({ byteOffset: off, byteLength: data.length });
      parts.push(data);
      off += data.length;
    };
    pushAcc(0, Buffer.alloc(9 * 2, 0));
    pushAcc(1, Buffer.alloc(9 * 12, 0));
    const posIdx = accs.length;
    accs.push({ count: 4, componentType: 5126, type: "VEC3" });
    pushAcc(posIdx, posData);
    const primObjs = prims.map((p) => {
      const flat = p.tris.flat();
      const idxData = Buffer.alloc(flat.length * 2);
      flat.forEach((v, i) => {
        idxData.writeUInt16LE(v, i * 2);
      });
      const idx = accs.length;
      accs.push({ count: flat.length, componentType: 5123, type: "SCALAR" });
      pushAcc(idx, idxData);
      const attributes: Record<string, number> = {};
      for (const a of p.attrs ?? ["POSITION"]) attributes[a] = posIdx;
      const prim: { indices: number; mode: number; material: number; attributes: Record<string, number>; targets?: Array<Record<string, number>> } = {
        indices: idx, mode: 4, material: p.material, attributes,
      };
      const nTargets = p.targets ?? 0;
      if (nTargets > 0) prim.targets = Array.from({ length: nTargets }, () => ({ POSITION: posIdx }));
      return prim;
    });
    gltf.bufferViews = views;
    gltf.meshes = [{ name: MULTISET_MESH, primitives: primObjs }];
    if (materialNames !== undefined) gltf.materials = materialNames.map((name) => ({ name }));
    return { gltf, bin: Buffer.concat(parts) };
  };
  const mainBuilt = mkGltf(
    mainPrims ?? [
      {
        tris: [
          [0, 1, 2],
          [1, 2, 3],
        ],
        material: 4,
      },
    ],
  );
  const candBuilt = mkGltf(candPrims);
  return { main: mainBuilt.gltf, cand: candBuilt.gltf, mainBin: mainBuilt.bin, candBin: candBuilt.bin };
}

describe("ship-superset triangle multiset (R5)", () => {
  it("RED F2 sparse-indexed hidden triangle reassigned to shirt is refused", () => {
    const { main, mainBin } = multisetPair(
      [{ tris: [[0, 0, 2]], material: 0 }, { tris: [[1, 2, 3]], material: 1 }],
      undefined,
      ["probe_hidden", "probe_skin", "probe_shirt"],
    );
    const source = main.meshes?.[0]?.primitives?.[0];
    const index = source?.indices;
    const accessor = index === undefined ? undefined : main.accessors?.[index];
    const views = main.bufferViews;
    if (accessor === undefined || views === undefined) throw new Error("missing sparse plant fixture data");

    // Replace index 1 with vertex 1, yielding the hidden face [0, 1, 2].
    const sparseIndices = views.length;
    views.push(
      { byteOffset: mainBin.length, byteLength: 1 },
      { byteOffset: mainBin.length + 2, byteLength: 2 },
    );
    accessor.sparse = {
      count: 1,
      indices: { bufferView: sparseIndices, componentType: 5121 },
      values: { bufferView: sparseIndices + 1 },
    };
    const bin = Buffer.concat([mainBin, Buffer.from([1, 0, 1, 0])]);
    const candidate = structuredClone(main);
    const moved = candidate.meshes?.[0]?.primitives?.[0];
    if (moved === undefined) throw new Error("missing sparse plant candidate triangle");
    moved.material = 2;

    const losses = findLosses(main, candidate, new Set(), { main: bin, candidate: bin });
    console.log(`F2 sparse-indexed hidden-to-shirt plant losses=${JSON.stringify(losses)}`);
    expect(losses).toEqual([
      expect.stringContaining(`${MULTISET_MESH} unsupported index layout: candidate sparse index accessor ${index}`),
    ]);
  });

  it("GREEN trim-and-append relayout passes with BINs, legacy-strict without", () => {
    const { main, cand, mainBin, candBin } = multisetPair([
      { tris: [[0, 1, 2]], material: 4 },
      { tris: [[1, 2, 3]], material: 4 },
    ]);
    expect(findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin })).toEqual([]);
    const legacy = findLosses(main, cand, new Set());
    expect(legacy.some((l) => l.includes("primitive count mismatch") && l.includes(MULTISET_MESH))).toBe(true);
    const cli = runCli(main, cand, [], { main: mainBin, cand: candBin });
    expect(cli.code).toBe(0);
    expect(cli.out).toContain("OK");
  });

  it("RED dropped triangle names the missing triangle (i)", () => {
    const { main, cand, mainBin, candBin } = multisetPair([{ tris: [[0, 1, 2], [0, 1, 2]], material: 4 }]);
    const losses = findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin });
    const named = losses.filter((l) => l.includes("triangle missing in candidate") && l.includes(MULTISET_MESH));
    expect(named).toHaveLength(1);
    expect(named[0]).toContain("mainCount=1");
    expect(named[0]).toContain("candidateCount=0");
    expect(losses.some((l) => l.includes("mesh tri mismatch"))).toBe(false);
    const cli = runCli(main, cand, [], { main: mainBin, cand: candBin });
    expect(cli.code).toBe(1);
    expect(cli.out).toContain("triangle missing in candidate");
    expect(cli.out).toContain(MULTISET_MESH);
  });

  it("RED reassigned triangle material names the triangle (ii)", () => {
    const { main, cand, mainBin, candBin } = multisetPair([
      { tris: [[0, 1, 2]], material: 4 },
      { tris: [[1, 2, 3]], material: 9 },
    ]);
    const losses = findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin });
    const named = losses.filter((l) => l.includes("triangle missing in candidate") && l.includes(MULTISET_MESH));
    expect(named).toHaveLength(1);
    expect(named[0]).toContain("#mat4");
    const cli = runCli(main, cand, [], { main: mainBin, cand: candBin });
    expect(cli.code).toBe(1);
    expect(cli.out).toContain("triangle missing in candidate");
  });

  it("GREEN real run rc=0: S5 candidate carries the b9492ebb8 pre-image (R5c)", () => {
    const root = process.cwd();
    const mainBytes = historyBytes(
      root,
      "b9492ebb8",
      "apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.glb",
      KEVIN_PRE_IMAGE_SHA256,
    );
    expect(createHash("sha256").update(mainBytes).digest("hex"), "pre-image pin is 40492951").toBe(
      "4049295125a11dc398457701dfe3a55c8fd47d784dfeaed99e5e3e3ba3b92c72",
    );
    const dir = mkdtempSync(join(tmpdir(), "superset-r5c-"));
    const mainPath = join(dir, "main.glb");
    writeFileSync(mainPath, mainBytes as Buffer);
    const candPath = s9KevinPath();
    const out = execFileSync("pnpm", ["exec", "tsx", TOOL, "--main", mainPath, "--candidate", candPath], {
      encoding: "utf8",
      cwd: root,
    });
    expect(out).toContain("ship-superset OK");
  });
});

describe("ship-superset hidden->skin tightening (S10h2/B2)", () => {
  // Material slots: hidden moves admit ONLY the skin-named material.
  const NAMES = ["openclinxr_hidden_probe", "probe_skin", "probe_shirt", "probe_hair"];
  const HIDDEN = 0;
  const SKIN = 1;
  const SHIRT = 2;
  const HAIR = 3;
  // Main: hidden prim0 holds A=[0,1,2] (moved) and B=[1,2,3] (kept);
  // skin prim1 holds C=[0,2,3] (untouched skin tri).
  const MAIN_PRIMS = [
    { tris: [[0, 1, 2], [1, 2, 3]], material: HIDDEN },
    { tris: [[0, 2, 3]], material: SKIN },
  ];
  const keptHidden = [{ tris: [[1, 2, 3]], material: HIDDEN }];
  const keptSkin = [{ tris: [[0, 2, 3]], material: SKIN }];

  function b2Losses(freshMaterial: number, freshTris: number[][] = [[0, 1, 2]]): string[] {
    const { main, cand, mainBin, candBin } = multisetPair(
      [...keptHidden, ...keptSkin, { tris: freshTris, material: freshMaterial }],
      MAIN_PRIMS,
      NAMES,
    );
    return findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin });
  }

  it("GREEN hidden->skin move under the skin-named material passes", () => {
    const losses = b2Losses(SKIN);
    expect(losses, "exact skin-named rehome is the admitted class").toEqual([]);
  });

  it("RED (i) survived tri reassigned to the shirt material fails naming the key", () => {
    // eslint-disable-next-line no-console
    console.log(`B2 plant (i) shirt-reassign: before fresh material=probe_skin(${SKIN}) after fresh material=probe_shirt(${SHIRT})`);
    const losses = b2Losses(SHIRT);
    const named = losses.filter((l) => l.includes("triangle missing in candidate") && l.includes(MULTISET_MESH));
    expect(named, "shirt reassignment must fail").not.toHaveLength(0);
    expect(named[0]).toContain("#mat0");
    // eslint-disable-next-line no-console
    console.log(`Tests: B2 plant (i) RED GREEN: shirt-reassigned hidden tri refused naming ${MULTISET_MESH}`);
  });

  it("RED (ii) survived tri reassigned to the hair material fails naming the key", () => {
    // eslint-disable-next-line no-console
    console.log(`B2 plant (ii) hair-reassign: before fresh material=probe_skin(${SKIN}) after fresh material=probe_hair(${HAIR})`);
    const losses = b2Losses(HAIR);
    const named = losses.filter((l) => l.includes("triangle missing in candidate") && l.includes(MULTISET_MESH));
    expect(named, "hair reassignment must fail").not.toHaveLength(0);
    expect(named[0]).toContain("#mat0");
    // eslint-disable-next-line no-console
    console.log(`Tests: B2 plant (ii) RED GREEN: hair-reassigned hidden tri refused naming ${MULTISET_MESH}`);
  });

  it("RED (iii) one duplicate of a multiplicity-2 key dropped fails on the count", () => {
    const mainMulti = [
      { tris: [[0, 1, 2], [0, 1, 2], [1, 2, 3]], material: HIDDEN },
      { tris: [[0, 2, 3]], material: SKIN },
    ];
    const { main, cand, mainBin, candBin } = multisetPair(
      [...keptHidden, ...keptSkin, { tris: [[0, 1, 2]], material: SKIN }],
      mainMulti,
      NAMES,
    );
    // eslint-disable-next-line no-console
    console.log("B2 plant (iii) multiplicity-drop: before qualifying skin count=2 after qualifying skin count=1 (mainCount=2)");
    const losses = findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin });
    const named = losses.filter((l) => l.includes("triangle missing in candidate") && l.includes(MULTISET_MESH));
    expect(named, "short multiplicity must fail").not.toHaveLength(0);
    expect(named[0]).toContain("mainCount=2");
    // eslint-disable-next-line no-console
    console.log(`Tests: B2 plant (iii) RED GREEN: multiplicity-2 key held once refused naming ${MULTISET_MESH}`);
  });

  it("RED (ii) ambiguous skin source throws naming the mesh and both candidates", () => {
    // B1 (s10h3): main carries TWO distinct non-hidden materials (skin +
    // shirt), so the chain-stage derivation
    // (skin_material_index in unhide-neckline-opening.py main) cannot name one skin.
    const MAIN_AMBIG = [
      { tris: [[0, 1, 2], [1, 2, 3]], material: HIDDEN },
      { tris: [[0, 2, 3]], material: SKIN },
      { tris: [[0, 1, 3]], material: SHIRT },
    ];
    const { main, cand, mainBin, candBin } = multisetPair(
      [
        ...keptHidden,
        ...keptSkin,
        { tris: [[0, 1, 3]], material: SHIRT },
        { tris: [[0, 1, 2]], material: SKIN },
      ],
      MAIN_AMBIG,
      NAMES,
    );
    // eslint-disable-next-line no-console
    console.log(
      `B2 plant (ii) ambiguous-skin: before main non-hidden=[probe_skin(${SKIN}),probe_shirt(${SHIRT})] after findLosses throws`,
    );
    let message = "";
    try {
      findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin });
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message, "ambiguous skin source must throw").toMatch(/skin-material identity failed/);
    expect(message, "error names the mesh").toContain(MULTISET_MESH);
    expect(message, "error names the skin candidate").toContain("probe_skin");
    expect(message, "error names the second candidate").toContain("probe_shirt");
    // eslint-disable-next-line no-console
    console.log(`Tests: B2 plant (ii) RED GREEN: ambiguous skin source threw naming ${MULTISET_MESH}`);
  });

  it("RED (ii-zero) main with hidden tris but no skin material throws naming the mesh", () => {
    // B1 (s10h3): main has hidden tris yet zero non-hidden materials — the
    // chain stage itself would refuse (no skin primitive to rehome to).
    const MAIN_NOSKIN = [{ tris: [[0, 1, 2], [1, 2, 3]], material: HIDDEN }];
    const { main, cand, mainBin, candBin } = multisetPair(
      [...keptHidden, { tris: [[0, 1, 2]], material: SKIN }],
      MAIN_NOSKIN,
      NAMES,
    );
    // eslint-disable-next-line no-console
    console.log("B2 plant (ii-zero) no-skin: before main non-hidden=[] after findLosses throws");
    let message = "";
    try {
      findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin });
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message, "zero skin candidates must throw").toMatch(/skin-material identity failed/);
    expect(message, "error names the mesh").toContain(MULTISET_MESH);
    // eslint-disable-next-line no-console
    console.log(`Tests: B2 plant (ii-zero) RED GREEN: zero-skin source threw naming ${MULTISET_MESH}`);
  });

  it("GREEN (iii) known-good: apps ad61615d carries the b9492ebb8 main (R5 tight rc=0)", () => {
    const root = process.cwd();
    const mainBytes = historyBytes(
      root,
      "b9492ebb8",
      "apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.glb",
      KEVIN_PRE_IMAGE_SHA256,
    );
    const mainSha = createHash("sha256").update(mainBytes).digest("hex").slice(0, 16);
    // eslint-disable-next-line no-console
    console.log(`B2 plant (iii) known-good: before main=${mainSha} after candidate=d4613722a mpfb-peds-nurse-kevin.glb`);
    const dir = mkdtempSync(join(tmpdir(), "superset-b2iii-"));
    const mainPath = join(dir, "main.glb");
    writeFileSync(mainPath, mainBytes as Buffer);
    const candPath = s9KevinPath();
    const out = execFileSync("pnpm", ["exec", "tsx", TOOL, "--main", mainPath, "--candidate", candPath], {
      encoding: "utf8",
      cwd: root,
    });
    expect(out).toContain("ship-superset OK");
    expect(out).toContain("carries every loss class");
    // eslint-disable-next-line no-console
    console.log("Tests: B2 plant (iii) GREEN GREEN: known-good ad61615d passes the single-skin gate (R5 tight rc=0)");
  });
});

describe("ship-superset rehomed-primitive structure (S10h2/B3)", () => {
  const NAMES = ["openclinxr_hidden_probe", "probe_skin"];
  const HIDDEN = 0;
  const SKIN = 1;
  const FULL = { attrs: ["POSITION", "NORMAL"], targets: 1 };
  const MAIN_PRIMS = [
    { tris: [[0, 1, 2], [1, 2, 3]], material: HIDDEN, ...FULL },
    { tris: [[0, 2, 3]], material: SKIN, ...FULL },
  ];
  const keptHidden = [{ tris: [[1, 2, 3]], material: HIDDEN, ...FULL }];
  const keptSkin = [{ tris: [[0, 2, 3]], material: SKIN, ...FULL }];

  it("GREEN rehomed append with matching attrs+morphs passes", () => {
    const { main, cand, mainBin, candBin } = multisetPair(
      [...keptHidden, ...keptSkin, { tris: [[0, 1, 2]], material: SKIN, ...FULL }],
      MAIN_PRIMS,
      NAMES,
    );
    expect(findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin })).toEqual([]);
  });

  it("RED appended prim missing NORMAL fails naming the destination prim", () => {
    // eslint-disable-next-line no-console
    console.log("B3 plant (a) missing-NORMAL: before fresh attrs=[NORMAL,POSITION] after fresh attrs=[POSITION]");
    const { main, cand, mainBin, candBin } = multisetPair(
      [...keptHidden, ...keptSkin, { tris: [[0, 1, 2]], material: SKIN, attrs: ["POSITION"], targets: 1 }],
      MAIN_PRIMS,
      NAMES,
    );
    const losses = findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin });
    const named = losses.filter((l) => l.includes("rehomed source primitive") && l.includes(MULTISET_MESH));
    expect(named, "NORMAL-deficient destination prim must fail").not.toHaveLength(0);
    expect(named[0]).toContain("primitive 2 attributes [POSITION] do not match rehomed source primitive 0");
    // eslint-disable-next-line no-console
    console.log(`Tests: B3 plant (a) RED GREEN: NORMAL-deficient appended prim refused naming ${MULTISET_MESH} prim 2`);
  });

  it("RED appended prim missing a morph target fails naming the destination prim", () => {
    // eslint-disable-next-line no-console
    console.log("B3 plant (b) missing-morph: before fresh targets=1:[POSITION] after fresh targets=0:[]");
    const { main, cand, mainBin, candBin } = multisetPair(
      [...keptHidden, ...keptSkin, { tris: [[0, 1, 2]], material: SKIN, attrs: ["POSITION", "NORMAL"], targets: 0 }],
      MAIN_PRIMS,
      NAMES,
    );
    const losses = findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin });
    const named = losses.filter((l) => l.includes("rehomed source primitive") && l.includes(MULTISET_MESH));
    expect(named, "morph-deficient destination prim must fail").not.toHaveLength(0);
    expect(named[0]).toContain("primitive 2 targets 0:[] do not match rehomed source primitive 0");
    // eslint-disable-next-line no-console
    console.log(`Tests: B3 plant (b) RED GREEN: morph-deficient appended prim refused naming ${MULTISET_MESH} prim 2`);
  });

  it("R1: an appended morph accessor may be copied but its payload must match", () => {
    const { main, cand, mainBin, candBin } = multisetPair(
      [...keptHidden, ...keptSkin, { tris: [[0, 1, 2]], material: SKIN, ...FULL }],
      MAIN_PRIMS,
      NAMES,
    );
    const target = cand.meshes?.[0]?.primitives?.[2]?.targets?.[0];
    const sourceIndex = target?.["POSITION"];
    const source = sourceIndex === undefined ? undefined : cand.accessors?.[sourceIndex];
    const view = source?.bufferView === undefined ? undefined : cand.bufferViews?.[source.bufferView];
    if (target === undefined || source === undefined || view?.byteLength === undefined) {
      throw new Error("missing morph target fixture");
    }
    const offset = view.byteOffset ?? 0;
    target["POSITION"] = addAccessor(cand, source);
    const bin = Buffer.concat([candBin, candBin.subarray(offset, offset + view.byteLength)]);
    expect(findLosses(main, cand, new Set(), { main: mainBin, candidate: bin })).toEqual([]);
    const before = bin.readFloatLE(candBin.length);
    bin.writeFloatLE(before + 0.01, candBin.length);
    console.log(`R1 morph payload: target POSITION x[0] ${before} -> ${bin.readFloatLE(candBin.length)}`);
    expect(findLosses(main, cand, new Set(), { main: mainBin, candidate: bin })).toEqual([
      expect.stringContaining(`R1 appended accessor mismatch: ${MULTISET_MESH} primitive 2 target 0 POSITION`),
    ]);
  });
});

describe("Kevin shipping gate review plants", () => {
  const kevinRel = "apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.glb";
  const shippedPath = s9KevinPath();
  const bodyName = "mpfb_peds_nurse_kevin_body";

  function kevinPair() {
    const dir = mkdtempSync(join(tmpdir(), "superset-kevin-review-"));
    const mainPath = join(dir, "main.glb");
    writeFileSync(mainPath, execFileSync("git", ["show", `142894c96:${kevinRel}`], {
      maxBuffer: 64 * 1024 * 1024,
    }));
    const main = readGlb(mainPath);
    const shipped = readGlb(shippedPath);
    const mainBody = main.json.meshes?.find((entry) => entry.name === bodyName);
    const body = shipped.json.meshes?.find((entry) => entry.name === bodyName);
    const appendedIndex = mainBody?.primitives?.length;
    const appended = appendedIndex === undefined ? undefined : body?.primitives?.[appendedIndex];
    if (appendedIndex === undefined || appended === undefined) throw new Error("Kevin appended body primitive missing");
    return { main, shipped, appendedIndex, appended };
  }

  function persistPlant(name: string, gltf: GltfRoot, bin: Buffer): void {
    const dir = process.env["KEVIN_SUPERSET_PLANT_DIR"];
    if (dir !== undefined) writeFileSync(join(dir, name), glbBytes(gltf, bin), { flag: "wx" });
  }

  function expectShippedGreen(main: ReturnType<typeof readGlb>): void {
    const clean = readGlb(shippedPath);
    expect(findLosses(main.json, clean.json, new Set(), { main: main.bin, candidate: clean.bin })).toEqual([]);
    console.log("Unmodified shipped Kevin GLB: GREEN");
  }

  it("plant a (R1): shifted TEXCOORD_0 on an appended primitive is RED", () => {
    const { main, shipped, appended, appendedIndex } = kevinPair();
    const json = shipped.json as GltfRoot & { buffers?: Array<{ byteLength: number }> };
    const uvIndex = appended.attributes?.["TEXCOORD_0"];
    const uv = uvIndex === undefined ? undefined : json.accessors?.[uvIndex];
    const view = uv?.bufferView === undefined ? undefined : json.bufferViews?.[uv.bufferView];
    const buffer = json.buffers?.[0];
    if (
      uv === undefined || uv.componentType !== 5126 || uv.type !== "VEC2" || typeof uv.count !== "number" ||
      uv.sparse !== undefined || view === undefined || json.accessors === undefined ||
      json.bufferViews === undefined || appended.attributes === undefined || buffer === undefined
    ) throw new Error("plant a requires a dense float VEC2 accessor");

    const start = (view.byteOffset ?? 0) + (uv.byteOffset ?? 0);
    const stride = view.byteStride ?? 8;
    const shifted = Buffer.alloc(uv.count * 8);
    for (let i = 0; i < uv.count; i += 1) {
      const offset = start + i * stride;
      shifted.writeFloatLE(shipped.bin.readFloatLE(offset) + 0.01, i * 8);
      shipped.bin.copy(shifted, i * 8 + 4, offset + 4, offset + 8);
    }
    const copied = Buffer.from(shifted);
    for (let i = 0; i < uv.count; i += 1) copied.writeFloatLE(shipped.bin.readFloatLE(start + i * stride), i * 8);
    const newIndex = json.accessors.length;
    json.accessors.push({ ...uv, bufferView: json.bufferViews.length, byteOffset: 0 });
    json.bufferViews.push({ buffer: 0, byteOffset: shipped.bin.length, byteLength: shifted.length });
    appended.attributes["TEXCOORD_0"] = newIndex;
    const bin = Buffer.concat([shipped.bin, shifted]);
    buffer.byteLength = bin.length;

    expect(findLosses(main.json, json, new Set(), {
      main: main.bin, candidate: Buffer.concat([shipped.bin, copied]),
    })).toEqual([]);
    console.log(`plant a: TEXCOORD_0 accessor ${uvIndex} -> ${newIndex}, u[0] ${shipped.bin.readFloatLE(start)} -> ${shifted.readFloatLE(0)}`);
    persistPlant("plant-a-shifted-uv.glb", json, bin);
    const losses = findLosses(main.json, json, new Set(), { main: main.bin, candidate: bin });
    expect(losses).toContainEqual(
      expect.stringContaining(`R1 appended accessor mismatch: ${bodyName} primitive ${appendedIndex} attribute TEXCOORD_0`),
    );
    console.log(losses[0]);
    expectShippedGreen(main);
  });

  it("plant b (R3): reversing one moved face is RED", () => {
    const { main, shipped, appended } = kevinPair();
    const indices = appended.indices === undefined ? undefined : shipped.json.accessors?.[appended.indices];
    const view = indices?.bufferView === undefined ? undefined : shipped.json.bufferViews?.[indices.bufferView];
    if (indices === undefined || view === undefined || indices.sparse !== undefined) {
      throw new Error("plant b requires dense indices");
    }
    const size = typeof indices.componentType === "number" ? CT_SIZE[indices.componentType] : undefined;
    if (size === undefined) throw new Error("plant b requires a known index component type");
    const stride = view.byteStride ?? size;
    const start = (view.byteOffset ?? 0) + (indices.byteOffset ?? 0);
    const bin = Buffer.from(shipped.bin);
    const face = Buffer.concat([0, 1, 2].map((i) => bin.subarray(start + i * stride, start + i * stride + size)));
    face.copy(bin, start, size, size * 2);
    face.copy(bin, start + stride, size * 2);
    face.copy(bin, start + 2 * stride, 0, size);
    expect(findLosses(main.json, shipped.json, new Set(), { main: main.bin, candidate: bin })).toEqual([]);

    face.copy(bin, start, 0, size);
    face.copy(bin, start + 2 * stride, size, size * 2);
    const reversed = Buffer.concat([0, 1, 2].map((i) => bin.subarray(start + i * stride, start + i * stride + size)));
    console.log(`plant b: moved face index bytes ${face.toString("hex")} -> ${reversed.toString("hex")}`);
    persistPlant("plant-b-reversed-face.glb", shipped.json, bin);
    const losses = findLosses(main.json, shipped.json, new Set(), { main: main.bin, candidate: bin });
    expect(losses).toContainEqual(expect.stringContaining(`${bodyName} triangle missing in candidate`));
    console.log(losses[0]);
    expectShippedGreen(main);
  });

  it.each([5, 6])("R3: BIN-backed mode %i is refused with a named error", (mode) => {
    const { main, shipped, appended, appendedIndex } = kevinPair();
    appended.mode = mode;
    expect(() => findLosses(main.json, shipped.json, new Set(), { main: main.bin, candidate: shipped.bin })).toThrow(
      `ship-superset R3: mesh "${bodyName}" primitive ${appendedIndex} has unsupported mode ${mode}`,
    );
  });

  it("plant c (R6): an altered second slot with the skin name is RED", () => {
    const { main, shipped, appended } = kevinPair();
    const materials = shipped.json.materials;
    const slot = appended.material;
    const skin = slot === undefined ? undefined : materials?.[slot];
    if (materials === undefined || skin?.name === undefined) throw new Error("plant c requires the named skin slot");
    const alias = { ...skin, pbrMetallicRoughness: { baseColorFactor: [0, 1, 0, 1] } };
    appended.material = materials.length;
    materials.push(alias);
    console.log(`plant c: appended material ${slot} -> ${appended.material}, source ${JSON.stringify(skin)}, alias ${JSON.stringify(alias)}`);
    persistPlant("plant-c-skin-slot-alias.glb", shipped.json, shipped.bin);
    expect(() => findLosses(main.json, shipped.json, new Set(), { main: main.bin, candidate: shipped.bin })).toThrow(
      `ship-superset R6: skin-material identity failed for mesh "${bodyName}": candidate slots`,
    );
    expectShippedGreen(main);
  });

  const A = [0, 1, 2];
  const B = [0, 2, 3];
  const C = [1, 2, 3];
  const HIDDEN = 0;
  const SKIN = 1;
  const HIDDEN_SECOND = 2;
  const NAMES = ["probe_hidden", "probe_skin", "probe_hidden_second"];

  it("plant d (R2): an exact skin match cannot also pay a hidden deficit", () => {
    const { main, cand, mainBin, candBin } = multisetPair(
      [{ tris: [C], material: HIDDEN }, { tris: [A], material: SKIN }],
      [{ tris: [A], material: HIDDEN }, { tris: [A], material: SKIN }],
      NAMES,
    );
    console.log("plant d: coincident face [0,1,2] counts under [hidden,skin] [1,1] -> [0,1], total triangles unchanged");
    persistPlant("plant-d-double-use.glb", cand, candBin);
    const losses = findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin });
    expect(losses).toEqual([expect.stringMatching(/triangle missing in candidate: .*#mat0 mainCount=1 candidateCount=0/)]);
    console.log(losses[0]);
    expectShippedGreen(kevinPair().main);
  });

  it("R2: two hidden slots cannot spend the same surplus skin copy", () => {
    const { main, cand, mainBin, candBin } = multisetPair(
      [{ tris: [C], material: HIDDEN }, { tris: [B, A], material: SKIN }, { tris: [], material: HIDDEN_SECOND }],
      [{ tris: [A], material: HIDDEN }, { tris: [B], material: SKIN }, { tris: [A], material: HIDDEN_SECOND }],
      NAMES,
    );
    expect(findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin })).toEqual([
      expect.stringMatching(/triangle missing in candidate: .*#mat2 mainCount=1 candidateCount=0/),
    ]);
  });

  it("plant e (R2): one retained hidden copy plus one moved copy is GREEN", () => {
    const { main, cand, mainBin, candBin } = multisetPair(
      [{ tris: [A], material: HIDDEN }, { tris: [B], material: SKIN }, { tris: [A], material: SKIN }],
      [{ tris: [A, A], material: HIDDEN }, { tris: [B], material: SKIN }],
      NAMES,
    );
    console.log("plant e: coincident face [0,1,2] counts under [hidden,skin] [2,0] -> [1,1]");
    persistPlant("plant-e-partial-move.glb", cand, candBin);
    expect(findLosses(main, cand, new Set(), { main: mainBin, candidate: candBin })).toEqual([]);
    expectShippedGreen(kevinPair().main);
  });
});
