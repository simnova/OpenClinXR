import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendTargetBytes,
  type GlbJson,
  readGlbJsonAndBin,
  writeGlb,
} from "./couple-fitted-teeth-to-lip-viseme.ts";

const scratch: string[] = [];

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("coupled teeth GLB buffer reads", () => {
  it("preserves buffer-view tail bytes when the declared buffer length is stale", () => {
    const dir = mkdtempSync(path.join(tmpdir(), `coupled-teeth-glb-${process.pid}-`));
    scratch.push(dir);
    const glb = path.join(dir, "understated.glb");
    const tail = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
    const json: GlbJson = {
      buffers: [{ byteLength: 4 }],
      bufferViews: [{ buffer: 0, byteOffset: 4, byteLength: tail.length }],
      accessors: [],
      meshes: [],
    };
    writeGlb(json, Buffer.concat([Buffer.from([1, 2, 3, 4]), tail]), glb);

    const read = readGlbJsonAndBin(readFileSync(glb));
    const appended = appendTargetBytes(read.json, read.bin, new Float32Array([1, 2, 3]), 1);
    read.json.buffers[0]!.byteLength = appended.bin.length;

    expect(appended.bin.subarray(4, 8)).toEqual(tail);
    const spans = read.json.bufferViews
      .map((view) => ({ start: view.byteOffset ?? 0, end: (view.byteOffset ?? 0) + view.byteLength }))
      .sort((a, b) => a.start - b.start);
    for (let index = 1; index < spans.length; index += 1) {
      expect(spans[index]!.start).toBeGreaterThanOrEqual(spans[index - 1]!.end);
    }
    expect(read.json.bufferViews.at(-1)?.byteOffset).toBe(8);
  });

  it("keeps the declared length when it already covers every view", () => {
    const dir = mkdtempSync(path.join(tmpdir(), `coupled-teeth-glb-${process.pid}-`));
    scratch.push(dir);
    const glb = path.join(dir, "covered.glb");
    const json: GlbJson = {
      buffers: [{ byteLength: 4 }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 4 }],
      accessors: [],
      meshes: [],
    };
    writeGlb(json, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]), glb);

    const read = readGlbJsonAndBin(readFileSync(glb));

    expect([...read.bin]).toEqual([1, 2, 3, 4]);
  });

  it("rejects a buffer view that runs past the BIN chunk", () => {
    const dir = mkdtempSync(path.join(tmpdir(), `coupled-teeth-glb-${process.pid}-`));
    scratch.push(dir);
    const glb = path.join(dir, "overrun.glb");
    const json: GlbJson = {
      buffers: [{ byteLength: 4 }],
      bufferViews: [{ buffer: 0, byteOffset: 4, byteLength: 8 }],
      accessors: [],
      meshes: [],
    };
    writeGlb(json, Buffer.alloc(8), glb);

    expect(() => readGlbJsonAndBin(readFileSync(glb))).toThrow(
      "bufferView 0 ends at 12, past BIN chunk length 8",
    );
  });
});
