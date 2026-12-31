import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  CaptureFileServer,
  PERSON_CAPTURE_RIG,
  buildRenderStillArgs,
  PERSON_STILL_BACKGROUND,
  PERSON_STILL_VIEWS,
  StillStore,
  UiXrDevServerManager,
  childGlbGarmentRefusal,
  defaultRenderPersonStills,
  findGroomForGlb,
  isPersonGlbBytes,
  isStillView,
  type DevServerProcLike,
} from "./stills.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PUBLIC_HUMANOIDS = join(REPO_ROOT, "apps", "ui-xr", "public", "generated-humanoids");
const CANONICAL = ["front", "side", "three_quarter_left", "three_quarter_right", "interior"] as const;

function minimalGlbBytes(skinned: boolean): Buffer {
  const json = {
    asset: { version: "2.0" },
    ...(skinned ? { skins: [{ joints: [0] }] } : {}),
    nodes: [{ name: "body", mesh: 0, ...(skinned ? { skin: 0 } : {}) }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ componentType: 5126, count: 1, type: "VEC3", min: [0, 0, 0], max: [0, 0, 0] }],
  };
  const jsonText = JSON.stringify(json);
  const jsonPadded = jsonText.padEnd(Math.ceil(jsonText.length / 4) * 4, " ");
  const jsonBuf = Buffer.from(jsonPadded, "utf8");
  const binBuf = Buffer.alloc(0);
  const total = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(total, 8);
  const chunk0 = Buffer.alloc(8);
  chunk0.writeUInt32LE(jsonBuf.length, 0);
  chunk0.writeUInt32LE(0x4e4f534a, 4);
  const chunk1 = Buffer.alloc(8);
  chunk1.writeUInt32LE(binBuf.length, 0);
  chunk1.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, chunk0, jsonBuf, chunk1, binBuf]);
}

function writePersonGlbWithGroom(tmp: string, withGroom: boolean): string {
  const glb = join(tmp, "stem", "eye_texture", "a.glb");
  mkdirSync(dirname(glb), { recursive: true });
  writeFileSync(glb, minimalGlbBytes(true));
  if (withGroom) {
    const hairDir = join(tmp, "stem", "strand_hair");
    mkdirSync(hairDir, { recursive: true });
    writeFileSync(join(hairDir, "hair.cxrhair"), "groom-bytes");
    writeFileSync(
      join(hairDir, "strand-hair.json"),
      JSON.stringify({ "a.glb": { file: "hair.cxrhair", color: "#3b2a1e", headBone: "head", headLocalToBone: Array(16).fill(0) } }),
    );
  }
  return glb;
}

function fakePackRenderer(seen: Array<{ glb: string; interior: boolean }>, delayMs = 0, failWith?: unknown) {
  return async (glb: string, outDir: string, opts?: { interior?: boolean }): Promise<void> => {
    seen.push({ glb, interior: opts?.interior === true });
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    if (failWith !== undefined) throw failWith;
    mkdirSync(outDir, { recursive: true });
    for (const v of CANONICAL) writeFileSync(join(outDir, `${v}.png`), `png:${v}:${glb}`);
  };
}

function fakePersonRenderer(seen: string[], failTimes = 0) {
  let failuresLeft = failTimes;
  return async (glb: string, outDir: string): Promise<void> => {
    seen.push(glb);
    if (failuresLeft > 0) {
      failuresLeft -= 1;
      throw new Error("person capture boom");
    }
    mkdirSync(outDir, { recursive: true });
    for (const v of PERSON_STILL_VIEWS) writeFileSync(join(outDir, `${v}.png`), `png:person:${v}:${glb}`);
  };
}

function fakeProc(): DevServerProcLike & { killed: Array<string | undefined>; listeners: Map<string, Array<() => void>> } {
  const listeners = new Map<string, Array<() => void>>();
  const proc = {
    exitCode: null as number | null,
    signalCode: null as string | null,
    killed: [] as Array<string | undefined>,
    listeners,
    kill(signal?: string) {
      proc.killed.push(signal);
      proc.exitCode = 0;
      for (const cb of listeners.get("exit") ?? []) cb();
      return true;
    },
    once(event: string, cb: () => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), cb]);
      return proc;
    },
    off(event: string, cb: () => void) {
      listeners.set(event, (listeners.get(event) ?? []).filter((c) => c !== cb));
      return proc;
    },
  };
  return proc;
}

// ── CH2b child GLB garment guard ─────────────────────────────────────────────

function ringXZ(cx: number, cz: number, rx: number, rz: number, y: number, n = 12): Array<[number, number, number]> {
  const pts: Array<[number, number, number]> = [];
  for (let i = 0; i < n; i += 1) {
    const a = (2 * Math.PI * i) / n;
    pts.push([cx + rx * Math.cos(a), y, cz + rz * Math.sin(a)]);
  }
  return pts;
}

function mergeTubes(parts: Array<{ pos: number[]; idx: number[] }>): { pos: number[]; idx: number[] } {
  const pos: number[] = [];
  const idx: number[] = [];
  for (const part of parts) {
    const off = pos.length / 3;
    pos.push(...part.pos);
    idx.push(...part.idx.map((i) => i + off));
  }
  return { pos, idx };
}

function tubePoints(rings: Array<Array<[number, number, number]>>): { pos: number[]; idx: number[] } {
  const pos: number[] = [];
  const idx: number[] = [];
  rings.forEach((ringPts, ringIdx) => {
    const base = ringPts.length * ringIdx;
    ringPts.forEach((p) => pos.push(p[0], p[1], p[2]));
    if (ringIdx === 0) return;
    const prev = base - ringPts.length;
    for (let i = 0; i < ringPts.length; i += 1) {
      const j = (i + 1) % ringPts.length;
      idx.push(prev + i, base + i, base + j, prev + i, base + j, prev + j);
    }
  });
  return { pos, idx };
}

function childGlbBytes(opts: {
  tee?: boolean;
  tubeTop?: boolean;
  jeans?: boolean;
  tightJeans?: boolean;
  shoes?: boolean;
  transparentTee?: boolean;
  facelessJeans?: boolean;
  oneTriangleJeans?: boolean;
} = {}): Buffer {
  const H = 1.4;
  const ringsOf = (fr: (y: number) => Array<[number, number, number]>, y0: number, y1: number) => {
    const rings: Array<Array<[number, number, number]>> = [];
    for (let y = y0; y <= y1 + 1e-9; y += 0.04) rings.push(fr(y));
    return rings;
  };
  const bodyRings = [
    ...ringsOf((y) => ringXZ(0, 0, 0.15, 0.10, y), 0, H),
    ...ringsOf((y) => [...ringXZ(-0.08, 0, 0.065, 0.075, y), ...ringXZ(0.08, 0, 0.065, 0.075, y)], 0, 0.62),
  ];
  const meshesSpec: Array<{ name: string; pos: number[]; idx: number[]; transparent?: boolean }> = [];
  const body = tubePoints(bodyRings);
  meshesSpec.push({ name: "mpfb_test_body_mesh", pos: body.pos, idx: body.idx });
  if (opts.tee !== false && opts.tubeTop !== true) {
    const tee = tubePoints(ringsOf((y) => ringXZ(0, 0, 0.17, 0.115, y), 0.80, 1.22));
    meshesSpec.push({
      name: "makeclothes_library_toigo_t_shirt_mpfb_test_mesh",
      pos: tee.pos,
      idx: tee.idx,
      transparent: opts.transparentTee === true,
    });
  }
  if (opts.tubeTop === true) {
    const tube = tubePoints(ringsOf((y) => ringXZ(0, 0, 0.17, 0.115, y), 0.80, 1.22));
    meshesSpec.push({ name: "makeclothes_library_tube_top_mpfb_test_mesh", pos: tube.pos, idx: tube.idx });
  }
  if (opts.jeans !== false) {
    const legRings = ringsOf((y) => [...ringXZ(-0.08, 0, 0.08, 0.09, y), ...ringXZ(0.08, 0, 0.08, 0.09, y)], 0.06, 0.60);
    const torsoRings = ringsOf((y) => ringXZ(0, 0, 0.17, 0.115, y), 0.55, 0.85);
    // CH2c: leg rings carry 24 points, torso rings 12 — tubePoints assumes
    // uniform rings, so merge two correctly-indexed tubes (the old single
    // call produced bogus indices past the transition, which vertex-based
    // coverage never noticed).
    const jeans = mergeTubes([tubePoints(legRings), tubePoints(torsoRings)]);
    meshesSpec.push({
      name: opts.tightJeans === true
        ? "makeclothes_library_female_tight_jeans_pants_mpfb_test_mesh"
        : "makeclothes_library_straight_leg_jeans_pants_mpfb_test_mesh",
      pos: jeans.pos,
      idx: opts.facelessJeans === true ? [] : opts.oneTriangleJeans === true ? [0, 1, 2] : jeans.idx,
    });
  }
  if (opts.shoes !== false) {
    const shoeRings = ringsOf((y) => [...ringXZ(-0.08, 0.03, 0.07, 0.09, y), ...ringXZ(0.08, 0.03, 0.07, 0.09, y)], 0, 0.07);
    const shoe = tubePoints(shoeRings);
    meshesSpec.push({ name: "makeclothes_library_footwear_toigo_mj_cloth_shoes_mpfb_test_mesh", pos: shoe.pos, idx: shoe.idx });
  }

  const binParts: Buffer[] = [];
  let binOffset = 0;
  const alloc = (buf: Buffer): { off: number; len: number } => {
    const padded = Buffer.alloc(Math.ceil(buf.length / 4) * 4);
    buf.copy(padded);
    const off = binOffset;
    binParts.push(padded);
    binOffset += padded.length;
    return { off, len: buf.length };
  };
  const bufferViews: Array<{ byteOffset: number; byteLength: number }> = [];
  const accessors: Array<Record<string, unknown>> = [];
  const meshes = meshesSpec.map((spec) => {
    const posBuf = Buffer.alloc(spec.pos.length * 4);
    spec.pos.forEach((v, i) => posBuf.writeFloatLE(v, i * 4));
    const posAlloc = alloc(posBuf);
    bufferViews.push({ byteOffset: posAlloc.off, byteLength: posAlloc.len });
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < spec.pos.length; i += 3) {
      for (let a = 0; a < 3; a += 1) {
        min[a] = Math.min(min[a] as number, spec.pos[i + a] as number);
        max[a] = Math.max(max[a] as number, spec.pos[i + a] as number);
      }
    }
    accessors.push({ bufferView: bufferViews.length - 1, componentType: 5126, count: spec.pos.length / 3, type: "VEC3", min, max });
    const posAcc = accessors.length - 1;
    const idxBuf = Buffer.alloc(spec.idx.length * 2);
    spec.idx.forEach((v, i) => idxBuf.writeUInt16LE(v, i * 2));
    const idxAlloc = alloc(idxBuf);
    bufferViews.push({ byteOffset: idxAlloc.off, byteLength: idxAlloc.len });
    accessors.push({ bufferView: bufferViews.length - 1, componentType: 5123, count: spec.idx.length, type: "SCALAR" });
    const idxAcc = accessors.length - 1;
    return {
      name: spec.name,
      primitives: [{
        attributes: { POSITION: posAcc },
        indices: idxAcc,
        material: meshesSpec.indexOf(spec),
      }],
    };
  });
  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: meshesSpec.map((_, i) => i) }],
    nodes: meshesSpec.map((spec) => ({ name: spec.name, mesh: meshesSpec.indexOf(spec) })),
    meshes,
    materials: meshesSpec.map((spec) => spec.transparent === true
      ? { name: `mat_${spec.name}`, alphaMode: "BLEND", pbrMetallicRoughness: { baseColorFactor: [0.4, 0.4, 0.4, 0] } }
      : { name: `mat_${spec.name}` }),
    accessors,
    bufferViews,
    buffers: [{ byteLength: binOffset }],
  };
  const jsonBuf = Buffer.from(JSON.stringify(gltf).padEnd(Math.ceil(JSON.stringify(gltf).length / 4) * 4, " "), "utf8");
  const binBuf = Buffer.concat(binParts);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + binBuf.length, 8);
  const c0 = Buffer.alloc(8);
  c0.writeUInt32LE(jsonBuf.length, 0);
  c0.writeUInt32LE(0x4e4f534a, 4);
  const c1 = Buffer.alloc(8);
  c1.writeUInt32LE(binBuf.length, 0);
  c1.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, c0, jsonBuf, c1, binBuf]);
}

describe("CH2b child GLB garment guard (stills.ts)", () => {
  it("a dressed child GLB (marked tee, straight jeans, cloth shoes) passes", () => {
    expect(childGlbGarmentRefusal(childGlbBytes())).toBe("");
  });

  it("no shoes refuses", () => {
    expect(childGlbGarmentRefusal(childGlbBytes({ shoes: false }))).toContain("shoes");
  });

  it("a tube top does not satisfy the guard", () => {
    expect(childGlbGarmentRefusal(childGlbBytes({ tubeTop: true }))).toContain("top garment marked for children");
  });

  it("tight jeans (removed from the children's list) do not satisfy the guard", () => {
    expect(childGlbGarmentRefusal(childGlbBytes({ tightJeans: true }))).toContain("bottoms marked for children");
  });

  it("a fully transparent top does not count", () => {
    expect(childGlbGarmentRefusal(childGlbBytes({ transparentTee: true }))).toContain("top garment marked for children");
  });

  it("a faceless bottoms mesh does not count", () => {
    expect(childGlbGarmentRefusal(childGlbBytes({ facelessJeans: true }))).toContain("bottoms marked for children");
  });

  it("jeans whose indices are one waist triangle (leg positions still in the buffer) refuse", () => {
    // CH2c (reviews/CH2b FIX 2): coverage needs FACES in each slice.
    const refusal = childGlbGarmentRefusal(childGlbBytes({ oneTriangleJeans: true }));
    expect(refusal).toContain("thighs");
  });

  it("the shipped Maya file reads as tight jeans (unmarked since CH2b) from its real triangles", () => {
    // CH2c (reviews/CH2b §3): this reads the real GLB instead of seeding
    // a cache picture. Maya's mesh is female_tight_jeans, removed from
    // the children's marks in CH2b, so the GLB rule refuses her file;
    // the server route still draws her because she is a public asset
    // outside run folders (server.test.ts), never gated by this rule.
    const maya = join(REPO_ROOT, "apps", "ui-xr", "public", "generated-humanoids", "mpfb-peds-patient-child.glb");
    expect(childGlbGarmentRefusal(readFileSync(maya))).toContain("bottoms marked for children");
  });

  it("body-only refuses and unreadable bytes refuse", () => {
    expect(childGlbGarmentRefusal(childGlbBytes({ tee: false, jeans: false, shoes: false }))).toContain("does not prove a dressed child");
    expect(childGlbGarmentRefusal(Buffer.from("not a glb"))).toContain("cannot be read");
  });
});

describe("stills store routing (J2)", () => {
  it("recognises the canonical views and person views", () => {
    expect(isStillView("front")).toBe(true);
    expect(isStillView("face")).toBe(true);
    expect(isStillView("interior")).toBe(true);
    expect(isStillView("head_three_quarter")).toBe(true);
    expect(isStillView("nope")).toBe(false);
    expect(PERSON_STILL_VIEWS).toContain("front");
    expect(PERSON_STILL_VIEWS).toContain("face");
    expect(PERSON_STILL_VIEWS).toContain("head_three_quarter");
  });

  it("detects a skinned person GLB from its own bytes, not its path", () => {
    expect(isPersonGlbBytes(minimalGlbBytes(true))).toBe(true);
    expect(isPersonGlbBytes(minimalGlbBytes(false))).toBe(false);
    expect(isPersonGlbBytes(Buffer.from("bytes-a"))).toBe(false);
  });

  it("J2-3: Patient/Face/Hair views of one person share ONE browser capture batch", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-j2-person-"));
    const glb = writePersonGlbWithGroom(tmp, true);
    expect(findGroomForGlb(glb)?.groomPath).toBe(join(tmp, "stem", "strand_hair", "hair.cxrhair"));
    const personSeen: string[] = [];
    const packSeen: Array<{ glb: string; interior: boolean }> = [];
    const store = new StillStore({
      storeDir: join(tmp, "stills"),
      renderStill: fakePackRenderer(packSeen),
      renderPersonStills: fakePersonRenderer(personSeen),
    });
    const [front, face, head] = await Promise.all([
      store.getStill(glb, "front"),
      store.getStill(glb, "face"),
      store.getStill(glb, "head_three_quarter"),
    ]);
    expect(personSeen).toEqual([glb]);
    expect(packSeen).toEqual([]);
    expect(front.bytes.toString()).toContain("png:person:front:");
    expect(face.bytes.toString()).toContain("png:person:face:");
    expect(head.bytes.toString()).toContain("png:person:head_three_quarter:");
    // Sequential other views hit the batch's files, not a second capture.
    const side = await store.getStill(glb, "side");
    expect(side.bytes.toString()).toContain("png:person:side:");
    expect(personSeen).toEqual([glb]);
  });

  it("J2-3: a person with no groom still goes through the browser capture (no Blender head fallback)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-j2-nogroom-"));
    const glb = writePersonGlbWithGroom(tmp, false);
    const personSeen: string[] = [];
    const packSeen: Array<{ glb: string; interior: boolean }> = [];
    const store = new StillStore({
      storeDir: join(tmp, "stills"),
      renderStill: fakePackRenderer(packSeen),
      renderPersonStills: fakePersonRenderer(personSeen),
    });
    const head = await store.getStill(glb, "head_three_quarter");
    expect(head.bytes.toString()).toContain("png:person:head_three_quarter:");
    expect(personSeen).toEqual([glb]);
    expect(packSeen).toEqual([]);
  });

  it("J2-6: --interior only for the interior (room) request; a non-person front uses the pack without it", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-j2-interior-"));
    const glb = join(tmp, "box.glb");
    writeFileSync(glb, minimalGlbBytes(false));
    const packSeen: Array<{ glb: string; interior: boolean }> = [];
    const store = new StillStore({
      storeDir: join(tmp, "stills"),
      renderStill: fakePackRenderer(packSeen),
      renderPersonStills: async () => {
        throw new Error("person capture must not run for a non-person GLB");
      },
    });
    await store.getStill(glb, "front");
    expect(packSeen).toEqual([{ glb, interior: false }]);
  });

  it("J2-6: interior request passes interior:true (room pack)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-j2-room-"));
    const glb = join(tmp, "room.glb");
    writeFileSync(glb, minimalGlbBytes(false));
    const packSeen: Array<{ glb: string; interior: boolean }> = [];
    const store = new StillStore({ storeDir: join(tmp, "stills"), renderStill: fakePackRenderer(packSeen) });
    await store.getStill(glb, "interior");
    expect(packSeen).toEqual([{ glb, interior: true }]);
  });

  it("K2-6a: the real pack argument list carries --interior only for the room view", () => {
    const front = buildRenderStillArgs("/tmp/box.glb", "/tmp/out");
    expect(front).toContain("--glb");
    expect(front[front.indexOf("--glb") + 1]).toBe("/tmp/box.glb");
    expect(front).not.toContain("--interior");
    expect(front).not.toContain("--only-view");
    const frontExplicit = buildRenderStillArgs("/tmp/box.glb", "/tmp/out", { interior: false });
    expect(frontExplicit).not.toContain("--interior");
    const room = buildRenderStillArgs("/tmp/room.glb", "/tmp/out", { interior: true });
    expect(room).toContain("--interior");
    expect(room[room.indexOf("--only-view") + 1]).toBe("interior.png");
    expect(room[room.indexOf("--glb") + 1]).toBe("/tmp/room.glb");
  });

  it("J2: a warm pre-J2 pack cache (bald front at <sha>/front.png) is never served for a person view", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-j2-warmcache-"));
    const glb = writePersonGlbWithGroom(tmp, true);
    const sha = createHash("sha256").update(readFileSync(glb)).digest("hex");
    const legacyDir = join(tmp, "stills", sha);
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(legacyDir, "front.png"), "png:legacy-bald-front");
    writeFileSync(join(legacyDir, "head_three_quarter.png"), "png:legacy-head");
    const personSeen: string[] = [];
    const store = new StillStore({
      storeDir: join(tmp, "stills"),
      renderPersonStills: fakePersonRenderer(personSeen),
    });
    const front = await store.getStill(glb, "front");
    expect(front.bytes.toString()).toContain("png:person:front:");
    expect(personSeen).toEqual([glb]);
    expect(front.filePath).toContain(join("person", "front.png"));
  });

  it("a failed person capture is retried on the next request, not cached forever", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-j2-retry-"));
    const glb = writePersonGlbWithGroom(tmp, true);
    const personSeen: string[] = [];
    const store = new StillStore({
      storeDir: join(tmp, "stills"),
      renderPersonStills: fakePersonRenderer(personSeen, 1),
    });
    await expect(store.getStill(glb, "front")).rejects.toThrow("person capture boom");
    const retry = await store.getStill(glb, "front");
    expect(retry.bytes.toString()).toContain("png:person:front:");
    expect(personSeen).toEqual([glb, glb]);
  });

  it("renders a non-person once then serves from disk; changed bytes re-render", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-j2-cache-"));
    const glb = join(tmp, "a.glb");
    writeFileSync(glb, minimalGlbBytes(false));
    const seen: Array<{ glb: string; interior: boolean }> = [];
    const store = new StillStore({ storeDir: join(tmp, "stills"), renderStill: fakePackRenderer(seen) });
    const first = await store.getStill(glb, "front");
    expect(first.bytes.toString()).toContain("png:front:");
    await store.getStill(glb, "side");
    expect(seen.length).toBe(1);
    writeFileSync(glb, minimalGlbBytes(false).subarray(0, 40));
    await store.getStill(glb, "front");
    expect(seen.length).toBe(2);
  });

  it("surfaces renderer failure", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-j2-fail-"));
    const glb = join(tmp, "a.glb");
    writeFileSync(glb, minimalGlbBytes(false));
    const boom = Object.assign(new Error("blender boom\nline2"), { status: 502 });
    const store = new StillStore({ storeDir: join(tmp, "stills"), renderStill: fakePackRenderer([], 0, boom) });
    await expect(store.getStill(glb, "front")).rejects.toThrow("blender boom");
  });
});

describe("CaptureFileServer (J2-1)", () => {
  it("serves the run GLB, groom and a synthetic hair index under a token, with CORS, and nothing else", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-j2-files-"));
    const glb = writePersonGlbWithGroom(tmp, true);
    const groom = join(tmp, "stem", "strand_hair", "hair.cxrhair");
    writeFileSync(join(tmp, "secret.txt"), "secret");
    const entry = { file: "hair.cxrhair", color: "#3b2a1e", headBone: "head", headLocalToBone: [1, 0, 0, 0] };
    const files = await CaptureFileServer.start({ glbPath: glb, groomPath: groom, groomEntry: entry });
    try {
      const glbRes = await fetch(files.glbUrl);
      expect(glbRes.status).toBe(200);
      expect(glbRes.headers.get("access-control-allow-origin")).toBe("*");
      expect(Buffer.from(await glbRes.arrayBuffer()).equals(readFileSync(glb))).toBe(true);

      expect(files.indexUrl).toBeDefined();
      expect(files.groomUrl).toBeDefined();
      const index = (await (await fetch(files.indexUrl as string)).json()) as Record<string, { file: string; color: string }>;
      expect(index["a.glb"]?.color).toBe("#3b2a1e");
      const groomUrl = new URL(index["a.glb"]?.file ?? "", files.indexUrl).href;
      expect(groomUrl).toBe(files.groomUrl);
      expect(await (await fetch(groomUrl)).text()).toBe("groom-bytes");

      // No path from a request reaches the filesystem unchecked.
      for (const bad of [
        `${files.baseUrl}/capture/${files.token}/secret.txt`,
        `${files.baseUrl}/capture/${files.token}/%2e%2e%2fsecret.txt`,
        `${files.baseUrl}/capture/${files.token}/..%2fsecret.txt`,
        `${files.baseUrl}/capture/wrongtoken/person.glb`,
        `${files.baseUrl}/etc/passwd`,
        `${files.baseUrl}/capture/${files.token}/person.glb/extra`,
      ]) {
        const res = await fetch(bad);
        expect(res.status, bad).toBe(404);
        expect(await res.text()).not.toContain("secret");
      }
    } finally {
      await files.close();
    }
    await expect(fetch(files.glbUrl)).rejects.toThrow();
  });

  it("answers 404 (does not crash) when a served file is removed mid-capture", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-j2-files-gone-"));
    const glb = join(tmp, "a.glb");
    writeFileSync(glb, minimalGlbBytes(true));
    const files = await CaptureFileServer.start({ glbPath: glb });
    try {
      expect((await fetch(files.glbUrl)).status).toBe(200);
      rmSync(glb);
      const gone = await fetch(files.glbUrl);
      expect(gone.status).toBe(404);
    } finally {
      await files.close();
    }
  });

  it("refuses a groom or GLB that is missing or not a regular file", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-j2-files-refuse-"));
    const glb = join(tmp, "a.glb");
    writeFileSync(glb, minimalGlbBytes(true));
    await expect(CaptureFileServer.start({ glbPath: join(tmp, "nope.glb") })).rejects.toThrow(/nope\.glb/);
    await expect(
      CaptureFileServer.start({ glbPath: glb, groomPath: join(tmp, "nope.cxrhair"), groomEntry: { file: "x", color: "#000000", headBone: "head", headLocalToBone: [] } }),
    ).rejects.toThrow(/nope\.cxrhair/);
  });
});

describe("UiXrDevServerManager (J2-2)", () => {
  it("retries after a rejected spawn instead of caching the rejection forever", async () => {
    let spawns = 0;
    const proc = fakeProc();
    const manager = new UiXrDevServerManager({
      idleMs: 60_000,
      spawn: async () => {
        spawns += 1;
        if (spawns === 1) throw new Error("vite timeout");
        return { url: "http://127.0.0.1:1/", proc, stop: async () => proc.kill("SIGTERM") };
      },
    });
    await expect(manager.ensure()).rejects.toThrow("vite timeout");
    const server = await manager.ensure();
    expect(server.url).toBe("http://127.0.0.1:1/");
    expect(spawns).toBe(2);
    await manager.close();
  });

  it("reuses a live server and restarts a dead one", async () => {
    let spawns = 0;
    const procs = [fakeProc(), fakeProc()];
    const manager = new UiXrDevServerManager({
      idleMs: 60_000,
      spawn: async () => {
        const proc = procs[spawns] as (typeof procs)[number];
        spawns += 1;
        return { url: `http://127.0.0.1:${spawns}/`, proc, stop: async () => proc.kill("SIGTERM") };
      },
    });
    const first = await manager.ensure();
    const again = await manager.ensure();
    expect(again.url).toBe(first.url);
    expect(spawns).toBe(1);
    // The dev server dies.
    (procs[0] as { exitCode: number | null }).exitCode = 1;
    for (const cb of (procs[0] as { listeners: Map<string, Array<() => void>> }).listeners.get("exit") ?? []) cb();
    const restarted = await manager.ensure();
    expect(spawns).toBe(2);
    expect(restarted.url).not.toBe(first.url);
    await manager.close();
    expect((procs[1] as { killed: Array<unknown> }).killed.length).toBeGreaterThan(0);
  });

  it("a held lease suspends idle close until release (long captures outlive the idle window)", async () => {
    const proc = fakeProc();
    let stopped = 0;
    const manager = new UiXrDevServerManager({
      idleMs: 25,
      spawn: async () => ({
        url: "http://127.0.0.1:5/",
        proc,
        stop: async () => {
          stopped += 1;
          proc.kill("SIGTERM");
        },
      }),
    });
    await manager.acquire();
    await new Promise((r) => setTimeout(r, 80));
    expect(stopped).toBe(0);
    manager.release();
    await new Promise((r) => setTimeout(r, 80));
    expect(stopped).toBe(1);
    await manager.close();
  });

  it("closes the server when idle and leaves no process after close()", async () => {
    const proc = fakeProc();
    let stopped = 0;
    const manager = new UiXrDevServerManager({
      idleMs: 25,
      spawn: async () => ({
        url: "http://127.0.0.1:2/",
        proc,
        stop: async () => {
          stopped += 1;
          proc.kill("SIGTERM");
        },
      }),
    });
    await manager.ensure();
    await new Promise((r) => setTimeout(r, 80));
    expect(stopped).toBe(1);
    expect(proc.killed).toContain("SIGTERM");
    await manager.close();
    await manager.close();
    expect(stopped).toBe(1);
  });
});

function repoSnapshot(): { indexHash: string; entries: string[]; gitStatus: string } {
  const indexHash = createHash("sha256").update(readFileSync(join(PUBLIC_HUMANOIDS, "strand-hair.json"))).digest("hex");
  const entries = readdirSync(PUBLIC_HUMANOIDS).sort();
  const gitStatus = execFileSync("git", ["status", "--short"], { cwd: REPO_ROOT, encoding: "utf8" });
  return { indexHash, entries, gitStatus };
}

interface FakeCaptureRecord {
  gotos: string[];
  subjectSpecs: Array<Record<string, unknown>>;
  strandCalls: Array<{ assetPath: string; indexUrl?: string }>;
  backgrounds: string[];
  duringRepoMatches: boolean[];
  browserClosed: boolean;
  glbUrls: string[];
}

function fakeBrowserHarness(opts: { failOnGotoIndex?: number }): {
  record: FakeCaptureRecord;
  launchBrowser: () => Promise<never>;
  before: { indexHash: string; entries: string[]; gitStatus: string };
} {
  const before = repoSnapshot();
  const record: FakeCaptureRecord = {
    gotos: [],
    subjectSpecs: [],
    strandCalls: [],
    backgrounds: [],
    duringRepoMatches: [],
    browserClosed: false,
    glbUrls: [],
  };
  const launchBrowser = (async () => {
    const page = {
      goto: async (url: string) => {
        record.gotos.push(url);
        if (opts.failOnGotoIndex !== undefined && record.gotos.length - 1 === opts.failOnGotoIndex) {
          throw new Error("page goto boom");
        }
        const parsed = new URL(url);
        const spec = JSON.parse(parsed.searchParams.get("subject") ?? "{}") as Record<string, unknown>;
        record.subjectSpecs.push(spec);
        record.glbUrls.push(String(spec["bodyGlb"] ?? ""));
        // The GLB must really be served by the capture file server right now.
        const glbBytes = Buffer.from(await (await fetch(String(spec["bodyGlb"]))).arrayBuffer());
        expect(glbBytes.length).toBeGreaterThan(0);
      },
      evaluate: async (fn: unknown, arg?: unknown) => {
        const src = typeof fn === "function" ? fn.toString() : String(fn);
        if (src.includes("__openClinXrIsolatedSubjectEvidence")) return { ready: true, appText: "" };
        if (src.includes("__openClinXrLoadStrandHair")) {
          const a = arg as { assetPath: string; indexUrl?: string };
          record.strandCalls.push(a);
          if (a.indexUrl !== undefined) {
            const index = (await (await fetch(a.indexUrl)).json()) as Record<string, { file: string }>;
            expect(Object.keys(index)).toContain("a.glb");
          }
          return true;
        }
        if (src.includes(".background")) {
          record.backgrounds.push(String(arg ?? ""));
          return true;
        }
        if (src.includes("__openClinXrIsolatedRenderFrame")) return undefined;
        return undefined;
      },
      waitForTimeout: async () => undefined,
      locator: (_sel: string) => ({
        count: async () => 1,
        screenshot: async ({ path }: { path: string }) => {
          const during = repoSnapshot();
          record.duringRepoMatches.push(
            during.indexHash === before.indexHash
              && JSON.stringify(during.entries) === JSON.stringify(before.entries)
              && during.gitStatus === before.gitStatus,
          );
          writeFileSync(path, "png:fake-capture");
        },
      }),
      screenshot: async ({ path }: { path: string }) => {
        writeFileSync(path, "png:fake-capture");
      },
    };
    return {
      newPage: async () => page,
      close: async () => {
        record.browserClosed = true;
      },
    };
  }) as never;
  return { record, launchBrowser, before };
}

describe("defaultRenderPersonStills repo safety (J2-1)", () => {
  it("writes nothing under the repo before, during or after; killed halfway also leaves it clean", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-j2-repo-"));
    const glb = writePersonGlbWithGroom(tmp, true);
    const outDir = join(tmp, "out");
    const harness = fakeBrowserHarness({});
    const manager = new UiXrDevServerManager({
      idleMs: 60_000,
      spawn: async () => ({ url: "http://127.0.0.1:3/", proc: fakeProc(), stop: async () => undefined }),
    });
    try {
      await defaultRenderPersonStills(glb, outDir, {
        devServer: manager,
        launchBrowser: harness.launchBrowser,
        settleSteps: 1,
      });
    } finally {
      await manager.close();
    }
    for (const view of PERSON_STILL_VIEWS) expect(existsSync(join(outDir, `${view}.png`)), view).toBe(true);
    expect(harness.record.duringRepoMatches.length).toBeGreaterThan(0);
    expect(harness.record.duringRepoMatches.every(Boolean)).toBe(true);
    expect(repoSnapshot()).toEqual(harness.before);
    // One shared light-grey background, asked for every view.
    expect(new Set(harness.record.backgrounds)).toEqual(new Set([PERSON_STILL_BACKGROUND]));
    // J2-4: every view is captured under the clinic-like rig override.
    for (const spec of harness.record.subjectSpecs) {
      expect(spec["rigOverride"]).toEqual(PERSON_CAPTURE_RIG);
      expect(spec["bodyGlb"]).toContain("/capture/");
    }
    // GLB came from the capture file server, never the tracked public folder.
    for (const url of harness.record.glbUrls) {
      expect(url).toContain("/capture/");
      expect(url).not.toContain("generated-humanoids");
    }
    expect(harness.record.strandCalls.length).toBeGreaterThan(0);
    expect(harness.record.browserClosed).toBe(true);
  });

  it("a capture killed halfway (page throws) leaves the repo untouched and closes the file server", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-j2-repo-kill-"));
    const glb = writePersonGlbWithGroom(tmp, true);
    const harness = fakeBrowserHarness({ failOnGotoIndex: 1 });
    const manager = new UiXrDevServerManager({
      idleMs: 60_000,
      spawn: async () => ({ url: "http://127.0.0.1:4/", proc: fakeProc(), stop: async () => undefined }),
    });
    let glbUrl = "";
    try {
      await expect(
        defaultRenderPersonStills(glb, join(tmp, "out"), {
          devServer: manager,
          launchBrowser: harness.launchBrowser,
          settleSteps: 1,
        }),
      ).rejects.toThrow();
    } finally {
      await manager.close();
    }
    glbUrl = harness.record.glbUrls[0] ?? "";
    expect(glbUrl).toContain("/capture/");
    await expect(fetch(glbUrl)).rejects.toThrow();
    expect(repoSnapshot()).toEqual(harness.before);
    expect(harness.record.browserClosed).toBe(true);
  });
});

// ── K2-6c/d: real child processes ─────────────────────────────────────────────

const STILLS_TS = join(REPO_ROOT, "tools", "openclinxr", "recipe-graph", "stills.ts");

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGTERM");
    return;
  } catch {
    /* not a group leader or already gone */
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    /* already gone */
  }
}

async function waitUntil(label: string, timeoutMs: number, check: () => boolean): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
}

interface HarnessChild {
  child: ReturnType<typeof spawn>;
  output: () => string;
  exited: Promise<{ code: number | null; signal: string | null }>;
  serverPid: () => number;
}

function writeStandInServer(tmp: string): string {
  const script = join(tmp, "standin-server.cjs");
  writeFileSync(
    script,
    [
      'const http = require("node:http");',
      'const s = http.createServer((req, res) => res.end("standin"));',
      's.listen(0, "127.0.0.1", () => console.log("SERVER_READY " + s.address().port + " " + process.pid));',
      "",
    ].join("\n"),
  );
  return script;
}

function standInSpawnSource(): string {
  return [
    "const spawnStandIn = async () => {",
    "  const proc = spawn(process.execPath, [serverScript], { detached: true, stdio: [\"ignore\", \"pipe\", \"inherit\"] });",
    "  console.log(\"SERVER_PID \" + proc.pid);",
    "  const url = await new Promise((resolve, reject) => {",
    "    let buf = \"\";",
    "    proc.stdout.on(\"data\", (d) => {",
    "      buf += String(d);",
    "      const m = buf.match(/SERVER_READY (\\d+) (\\d+)/);",
    "      if (m) resolve(`http://127.0.0.1:${m[1]}/`);",
    "    });",
    "    proc.once(\"error\", reject);",
    "  });",
    "  return { url, proc, stop: async () => { try { process.kill(-proc.pid, \"SIGTERM\"); } catch { proc.kill(\"SIGTERM\"); } } };",
    "};",
  ].join("\n");
}

function spawnHarness(script: string, extraArgs: string[]): HarnessChild {
  // One process, no tsx wrapper: SIGKILL on the wrapper left the capture itself running for days.
  const child = spawn(process.execPath, ["--import", "tsx", script, ...extraArgs], { cwd: REPO_ROOT, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  child.stdout.on("data", (d: Buffer) => {
    buf += String(d);
  });
  let errBuf = "";
  child.stderr.on("data", (d: Buffer) => {
    errBuf += String(d);
  });
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolvePromise) => {
    child.once("exit", (code, signal) => resolvePromise({ code, signal }));
  });
  return {
    child,
    output: () => `${buf}\nSTDERR:${errBuf}`,
    exited,
    serverPid: () => {
      const m = buf.match(/SERVER_PID (\d+)/);
      if (!m) throw new Error(`no SERVER_PID in harness output:\n${buf}\nSTDERR:${errBuf}`);
      return Number(m[1]);
    },
  };
}

/** The command lines still running a script, read from the process list. */
function programsRunning(script: string): string[] {
  return execFileSync("/bin/ps", ["-axo", "command="], { encoding: "utf8" }).split("\n").filter((line) => line.includes(script));
}

describe("K2-6c: a real child holding a stand-in dev server takes it down on exit", () => {
  const leakedServerPids: number[] = [];

  function writeManagerHarness(tmp: string, serverScript: string): string {
    const script = join(tmp, "manager-harness.mts");
    writeFileSync(
      script,
      [
        'import { spawn } from "node:child_process";',
        `import { UiXrDevServerManager } from ${JSON.stringify(STILLS_TS)};`,
        `const serverScript = ${JSON.stringify(serverScript)};`,
        standInSpawnSource(),
        "const manager = new UiXrDevServerManager({ idleMs: 600_000, spawn: spawnStandIn });",
        "const handle = await manager.acquire();",
        'console.log("SERVER_PID " + handle.proc.pid);',
        'console.log("HARNESS_READY");',
        'process.on("SIGTERM", () => process.exit(0));',
        'process.stdin.on("data", () => process.exit(0));',
        "",
      ].join("\n"),
    );
    return script;
  }

  async function runScenario(tmp: string, act: (h: HarnessChild) => void): Promise<void> {
    const serverScript = writeStandInServer(tmp);
    const harness = spawnHarness(writeManagerHarness(tmp, serverScript), []);
    let serverPid: number | undefined;
    try {
      await waitUntil("HARNESS_READY", 30_000, () => harness.output().includes("HARNESS_READY"));
      serverPid = harness.serverPid();
      leakedServerPids.push(serverPid);
      expect(pidAlive(serverPid)).toBe(true);
      act(harness);
      const exit = await Promise.race([
        harness.exited,
        new Promise<never>((_resolvePromise, reject) => setTimeout(() => reject(new Error(`harness did not exit:\n${harness.output()}`)), 15_000)),
      ]);
      expect(exit.code).toBe(0);
      await waitUntil("stand-in server pid gone", 10_000, () => !pidAlive(serverPid as number));
      expect(pidAlive(serverPid)).toBe(false);
    } finally {
      if (serverPid !== undefined && pidAlive(serverPid)) killGroup(serverPid);
      if (harness.child.pid !== undefined && pidAlive(harness.child.pid)) harness.child.kill("SIGKILL");
    }
  }

  it("SIGTERM (then normal exit) kills the stand-in server the manager holds", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-k2-sigterm-"));
    await runScenario(tmp, (h) => h.child.kill("SIGTERM"));
  }, 90_000);

  it("a normal exit kills the stand-in server the manager holds", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-k2-exit-"));
    await runScenario(tmp, (h) => h.child.stdin.write("exit\n"));
  }, 90_000);
});

describe("K2-6d: SIGKILL mid-capture leaves git status and the tracked hair index untouched", () => {
  it("kills the capture process mid-capture and the repo is unchanged", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-k2-sigkill-"));
    const glb = writePersonGlbWithGroom(tmp, true);
    const serverScript = writeStandInServer(tmp);
    const captureScript = join(tmp, "capture-harness.mts");
    writeFileSync(
      captureScript,
      [
        'import { spawn } from "node:child_process";',
        `import { defaultRenderPersonStills, UiXrDevServerManager } from ${JSON.stringify(STILLS_TS)};`,
        `const serverScript = ${JSON.stringify(serverScript)};`,
        standInSpawnSource(),
        "const manager = new UiXrDevServerManager({ idleMs: 600_000, spawn: spawnStandIn });",
        "const page = {",
        "  goto: async () => { console.log(\"MID_CAPTURE\"); await new Promise(() => undefined); },",
        "  evaluate: async () => undefined,",
        "  waitForTimeout: async () => undefined,",
        "  locator: () => ({ count: async () => 0, screenshot: async () => undefined }),",
        "  screenshot: async () => undefined,",
        "};",
        "const launchBrowser = async () => ({ newPage: async () => page, close: async () => undefined });",
        `await defaultRenderPersonStills(${JSON.stringify(glb)}, ${JSON.stringify(join(tmp, "out"))}, { devServer: manager, launchBrowser, settleSteps: 1 });`,
        "",
      ].join("\n"),
    );
    const before = repoSnapshot();
    const harness = spawnHarness(captureScript, []);
    let serverPid: number | undefined;
    try {
      await waitUntil("MID_CAPTURE", 30_000, () => harness.output().includes("MID_CAPTURE"));
      const during = repoSnapshot();
      expect(during).toEqual(before);
      harness.child.kill("SIGKILL");
      const exit = await harness.exited;
      expect(exit.signal).toBe("SIGKILL");
      expect(programsRunning(captureScript)).toEqual([]);
      const after = repoSnapshot();
      expect(after.gitStatus).toBe(before.gitStatus);
      expect(after.indexHash).toBe(before.indexHash);
      expect(after.entries).toEqual(before.entries);
    } finally {
      // SIGKILL left the harness's stand-in server grandchild orphaned;
      // reap exactly that pid (printed by the harness spawn) and nothing else.
      try {
        serverPid = harness.serverPid();
      } catch {
        serverPid = undefined;
      }
      if (serverPid !== undefined && pidAlive(serverPid)) killGroup(serverPid);
      if (harness.child.pid !== undefined && pidAlive(harness.child.pid)) harness.child.kill("SIGKILL");
    }
  }, 90_000);
});
