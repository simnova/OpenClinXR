import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appendAnimationsToGlbBytes, graftAnimationsToGlbBytes } from "./add-missing-guard-clips.js";

/** Minimal GLB with one skinned joint, one mesh, and an unknown extension to preserve. */
function makeGlb(json: Record<string, unknown>, bin: Buffer): Uint8Array {
  let text = Buffer.from(JSON.stringify(json), "utf8");
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "ascii");
  header.writeUInt32LE(2, 4);
  const jh = Buffer.alloc(8);
  jh.writeUInt32LE(text.length, 0);
  jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8);
  bh.writeUInt32LE(bin.length, 0);
  bh.writeUInt32LE(0x004e4942, 4);
  const out = Buffer.concat([header, jh, text, bh, bin]);
  out.writeUInt32LE(out.length, 8);
  return new Uint8Array(out);
}

type ParsedGlbJson = {
  buffers: { byteLength: number }[];
  bufferViews: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
  accessors: { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string; min?: number[]; max?: number[] }[];
  animations: { name: string; channels: { sampler: number; target: { node: number; path: string } }[]; samplers: { input: number; output: number; interpolation?: string }[] }[];
  extensionsUsed?: string[];
  materials?: unknown[];
  meshes?: unknown[];
  nodes?: unknown[];
  [key: string]: unknown;
};

function parseGlb(bytes: Uint8Array): { json: ParsedGlbJson; bin: Buffer } {
  const n = new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + n)));
  const binLen = new DataView(bytes.buffer, bytes.byteOffset).getUint32(20 + n, true);
  const bin = Buffer.from(bytes.subarray(28 + n, 28 + n + binLen));
  return { json, bin };
}

const BASE_JSON = {
  asset: { version: "2.0" },
  extensionsUsed: ["OPENCLINXR_skin_shade"],
  materials: [{ name: "skin", extensions: { OPENCLINXR_skin_shade: { tile: 7 } } }],
  buffers: [{ byteLength: 24 }],
  bufferViews: [
    { buffer: 0, byteOffset: 0, byteLength: 12 },
    { buffer: 0, byteOffset: 12, byteLength: 12 },
  ],
  accessors: [
    { bufferView: 0, componentType: 5126, count: 1, type: "SCALAR", min: [0], max: [1] },
    { bufferView: 1, componentType: 5126, count: 1, type: "VEC4", min: [0, 0, 0, 1], max: [0, 0, 0, 1] },
  ],
  nodes: [
    { name: "wrist.R", rotation: [0, 0, 0, 1] },
    { name: "mesh-node", mesh: 0 },
  ],
  skins: [{ joints: [0], inverseBindMatrices: 0 }],
  meshes: [{ name: "body", primitives: [{ attributes: { POSITION: 1 } }] }],
  scenes: [{ nodes: [1] }],
  scene: 0,
  animations: [
    {
      name: "existing_clip",
      channels: [{ sampler: 0, target: { node: 0, path: "rotation" } }],
      samplers: [{ input: 0, interpolation: "LINEAR", output: 1 }],
    },
  ],
};

function fixture(): Uint8Array {
  const bin = Buffer.alloc(24);
  bin.writeFloatLE(0, 0);
  bin.writeFloatLE(0, 12);
  bin.writeFloatLE(0, 16);
  bin.writeFloatLE(0, 20);
  bin.writeFloatLE(1, 24 - 4);
  return makeGlb(structuredClone(BASE_JSON) as Record<string, unknown>, bin);
}

const NEW_CLIP = {
  clipName: "openclinxr_role_patient_guard_withdraw_ruq",
  tracks: [{
    boneName: "wristR",
    times: [0, 0.5, 1],
    values: [[0, 0, 0, 1], [0.1, 0.2, 0.3, 0.9], [0, 0, 0, 1]] as const,
  }],
};

describe("appendAnimationsToGlbBytes", () => {
  it("appends a clip by sanitised joint name and preserves every existing byte and extension", () => {
    const input = fixture();
    const output = appendAnimationsToGlbBytes(input, [NEW_CLIP]);
    const before = parseGlb(input);
    const after = parseGlb(output);

    // BIN prefix byte-identical for the declared input buffer length.
    expect(after.bin.subarray(0, 24).equals(before.bin.subarray(0, 24))).toBe(true);
    expect(after.json.buffers[0].byteLength).toBeGreaterThan(24);

    // Unknown extension and its material payload survive verbatim.
    expect(after.json.extensionsUsed).toEqual(["OPENCLINXR_skin_shade"]);
    expect(after.json.materials).toEqual(BASE_JSON.materials);

    // Pre-existing sections unchanged; appended accessors/views only grow the lists.
    expect(after.json.meshes).toEqual(BASE_JSON.meshes);
    expect(after.json.nodes).toEqual(BASE_JSON.nodes);
    expect(after.json.accessors.slice(0, 2)).toEqual(BASE_JSON.accessors);
    expect(after.json.animations[0]).toEqual(BASE_JSON.animations[0]);

    const appended = after.json.animations[1];
    expect(appended.name).toBe("openclinxr_role_patient_guard_withdraw_ruq");
    expect(appended.channels).toHaveLength(1);
    expect(appended.channels[0].target).toEqual({ node: 0, path: "rotation" });
    const sampler = appended.samplers[appended.channels[0].sampler];
    const timesAccessor = after.json.accessors[sampler.input];
    const timesView = after.json.bufferViews[timesAccessor.bufferView];
    const times = Array.from({ length: timesAccessor.count }, (_, i) => after.bin.readFloatLE(timesView.byteOffset + i * 4));
    expect(times).toEqual([0, 0.5, 1]);
    const valuesAccessor = after.json.accessors[sampler.output];
    const valuesView = after.json.bufferViews[valuesAccessor.bufferView];
    const values = Array.from({ length: 12 }, (_, i) => after.bin.readFloatLE(valuesView.byteOffset + i * 4));
    const expectedValues = [0, 0, 0, 1, 0.1, 0.2, 0.3, 0.9, 0, 0, 0, 1];
    values.forEach((v, i) => expect(v, `values[${i}]`).toBeCloseTo(expectedValues[i]!, 6));
    expect(valuesAccessor.min).toEqual([0, 0, 0, 0.9]);
    expect(valuesAccessor.max).toEqual([0.1, 0.2, 0.3, 1]);
  });

  it("refuses a clip name the file already carries", () => {
    const input = fixture();
    expect(() => appendAnimationsToGlbBytes(input, [{ clipName: "existing_clip", tracks: NEW_CLIP.tracks }])).toThrow(/already present/);
  });

  it("refuses a track bone that is not a joint of the rig", () => {
    const input = fixture();
    expect(() => appendAnimationsToGlbBytes(input, [{ clipName: "new_clip", tracks: [{ boneName: "nopeR", times: [0, 1], values: [[0, 0, 0, 1], [0, 0, 0, 1]] }] }])).toThrow(/not a joint/);
  });

  it("replaces a named clip in place and leaves every other animation and byte untouched", () => {
    const input = fixture();
    const replacement = {
      clipName: "existing_clip",
      tracks: [{
        boneName: "wristR",
        times: [0, 0.25, 1],
        values: [[0, 0, 0, 1], [0, 0.3, 0, 0.9], [0, 0, 0, 1]] as const,
      }],
    };
    const output = graftAnimationsToGlbBytes(input, [replacement], new Set(["existing_clip"]));
    const before = parseGlb(input);
    const after = parseGlb(output);
    expect(after.bin.subarray(0, 24).equals(before.bin.subarray(0, 24))).toBe(true);
    expect(after.json.extensionsUsed).toEqual(["OPENCLINXR_skin_shade"]);
    expect(after.json.materials).toEqual(BASE_JSON.materials);
    expect(after.json.meshes).toEqual(BASE_JSON.meshes);
    expect(after.json.animations).toHaveLength(1);
    expect(after.json.animations[0].name).toBe("existing_clip");
    const sampler = after.json.animations[0].samplers[0];
    const timesAccessor = after.json.accessors[sampler.input];
    const timesView = after.json.bufferViews[timesAccessor.bufferView];
    const times = Array.from({ length: timesAccessor.count }, (_, i) => after.bin.readFloatLE(timesView.byteOffset + i * 4));
    expect(times).toEqual([0, 0.25, 1]);
    expect(after.json.accessors.slice(0, 2)).toEqual(BASE_JSON.accessors);
    expect(after.json.bufferViews.slice(0, 1)).toEqual(BASE_JSON.bufferViews.slice(0, 1));
  });

  it("refuses to replace a clip the file does not carry", () => {
    expect(() =>
      graftAnimationsToGlbBytes(fixture(), [{ clipName: "absent_clip", tracks: NEW_CLIP.tracks }], new Set(["absent_clip"])),
    ).toThrow(/not present/);
  });

  it("removes a named clip's animation entry without touching any other bytes", () => {
    const input = fixture();
    const output = graftAnimationsToGlbBytes(input, [], new Set(), new Set(["existing_clip"]));
    const before = parseGlb(input);
    const after = parseGlb(output);
    expect(after.bin.subarray(0, 24).equals(before.bin.subarray(0, 24))).toBe(true);
    expect(after.json.extensionsUsed).toEqual(["OPENCLINXR_skin_shade"]);
    expect(after.json.meshes).toEqual(BASE_JSON.meshes);
    expect(after.json.animations).toEqual([]);
    expect(after.json.accessors.slice(0, 2)).toEqual(BASE_JSON.accessors);
  });

  it("refuses to remove a clip the file does not carry", () => {
    expect(() => graftAnimationsToGlbBytes(fixture(), [], new Set(), new Set(["absent_clip"]))).toThrow(/not present/);
  });

  it("round-trips through a file the way the recipe writes it", () => {
    const dir = mkdtempSync(join(tmpdir(), "guard-graft-"));
    const inPath = join(dir, "in.glb");
    const outPath = join(dir, "out.glb");
    writeFileSync(inPath, fixture());
    const output = appendAnimationsToGlbBytes(readFileSync(inPath), [NEW_CLIP]);
    writeFileSync(outPath, output);
    const { json } = parseGlb(readFileSync(outPath));
    expect(json.animations.map((a) => a.name)).toEqual(["existing_clip", "openclinxr_role_patient_guard_withdraw_ruq"]);
  });
});
