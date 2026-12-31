import { glbGeometryDigest } from "@openclinxr/factory-station-core/glb-geometry-digest";
import { describe, expect, it } from "vitest";

type Channel = { sampler: number; target: { node: number; path: string } };

/** A model with two bones and one two-sampler animation. */
function animated(channels: Channel[], keys = [0, 1, 5, 6]): Uint8Array {
  const doc = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: 16 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 8 }, { buffer: 0, byteOffset: 8, byteLength: 8 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 2, type: "SCALAR" }, { bufferView: 1, componentType: 5126, count: 2, type: "SCALAR" }],
    nodes: [{ name: "hip" }, { name: "knee" }],
    animations: [{ channels, samplers: [{ input: 0, output: 1 }, { input: 0, output: 1 }] }],
  };
  const text = JSON.stringify(doc);
  const json = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4, " "));
  const bin = Buffer.from(new Float32Array(keys).buffer);
  const header = Buffer.alloc(20);
  header.write("glTF", 0, "latin1");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + json.length + bin.length, 8);
  header.writeUInt32LE(json.length, 12);
  header.write("JSON", 16, "latin1");
  const chunk = Buffer.alloc(8);
  chunk.writeUInt32LE(bin.length, 0);
  chunk.write("BIN\0", 4, "latin1");
  return new Uint8Array(Buffer.concat([header, json, chunk, bin]));
}

const HIP: Channel = { sampler: 0, target: { node: 0, path: "rotation" } };
const KNEE: Channel = { sampler: 1, target: { node: 1, path: "rotation" } };

describe("the digest of a rig stage", () => {
  it("does not depend on the order the channels are written in", () => {
    expect(glbGeometryDigest(animated([KNEE, HIP]), {})).toBe(glbGeometryDigest(animated([HIP, KNEE]), {}));
  });

  it("changes when a channel moves to another bone or a key changes", () => {
    const base = glbGeometryDigest(animated([HIP, KNEE]), {});
    expect(glbGeometryDigest(animated([{ ...HIP, target: { node: 1, path: "rotation" } }, KNEE]), {})).not.toBe(base);
    expect(glbGeometryDigest(animated([HIP, KNEE], [0, 1, 5, 7]), {})).not.toBe(base);
  });

  it("leaves out the output it was told a stage may change", () => {
    const mask = { outputs: new Set([1]) };
    expect(glbGeometryDigest(animated([HIP, KNEE], [0, 1, 5, 7]), mask)).toBe(glbGeometryDigest(animated([HIP, KNEE]), mask));
  });
});
