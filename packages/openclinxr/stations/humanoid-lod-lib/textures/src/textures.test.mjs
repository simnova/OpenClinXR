import assert from "node:assert/strict";
import { test } from "node:test";
import { loadSharp } from "@station-humanoid-lod-lib/glb";
import { downsample } from "@station-humanoid-lod-lib/textures";

const sharp = loadSharp();

async function filter(pixels, channels, cap, role) {
  const input = await sharp(Buffer.from(pixels), {
    raw: { width: pixels.length / channels, height: 1, channels },
  }).png().toBuffer();
  const result = await downsample(input, { mimeType: "image/png" }, cap, role);
  const { data, info } = await sharp(result.payload).raw().toBuffer({ resolveWithObject: true });
  assert.equal(result.outputWidth, cap);
  assert.equal(result.outputHeight, 1);
  assert.equal(info.channels, channels);
  return [...data];
}

test("retains a nonblack albedo and excludes hidden RGB from visible alpha", async () => {
  const result = await filter([181, 95, 68, 128, 0, 255, 255, 0], 4, 1, "color-alpha");
  assert.deepEqual(result, [181, 95, 68, 64]);
  assert.deepEqual(await filter([181, 95, 68, 0, 181, 95, 68, 0], 4, 1, "color"), [181, 95, 68, 0]);
});

test("averages sRGB and numeric maps in their own transfer spaces", async () => {
  const pixels = [0, 0, 0, 255, 255, 255];
  assert.deepEqual(await filter(pixels, 3, 1, "color"), [188, 188, 188]);
  assert.deepEqual(await filter(pixels, 3, 1, "data"), [128, 128, 128]);
});

test("normalizes averaged tangent normals and treats fractional pixels by area", async () => {
  assert.deepEqual(await filter([0, 127, 128, 255, 128, 127], 3, 1, "normal"), [128, 128, 255]);
  assert.deepEqual(await filter([64, 64, 64, 128, 128, 128, 192, 192, 192], 3, 2, "data"),
    [85, 85, 85, 171, 171, 171]);
});
