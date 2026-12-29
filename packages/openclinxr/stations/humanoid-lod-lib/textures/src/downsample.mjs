// Texture downsampling for the humanoid room builder: encode one image
// under a pixel cap in its own transfer space. Split from the room
// builder's prepareTextures pass (now in @station-humanoid-lod-lib/room),
// which is this function's production caller.
import assert from "node:assert/strict";
import { loadSharp } from "@station-humanoid-lod-lib/glb";
import { resamplePixels } from "./resample.mjs";

let sharp;

function encode(pipeline, mimeType) {
  if (mimeType === "image/png") return pipeline.png({ compressionLevel: 9, adaptiveFiltering: true });
  return pipeline.jpeg({ quality: 86, chromaSubsampling: "4:4:4" });
}

export async function downsample(encoded, image, cap, role) {
  sharp ??= loadSharp();
  const color = role === "color" || role === "color-alpha";
  const input = sharp(encoded, { ignoreIcc: !color });
  const { width, height, channels, orientation } = await input.metadata();
  assert.ok(width > 0 && height > 0, "Texture has invalid dimensions");
  if (Math.max(width, height) <= cap) return { width, height, reason: "already-within-cap" };
  if (orientation && orientation !== 1) return { width, height, reason: "unsupported-oriented-texture" };
  if (channels < 3 && role === "normal") return { width, height, reason: "normal-missing-xyz" };

  const { data, info } = await input.toColourspace("srgb").raw({ depth: "uchar" })
    .toBuffer({ resolveWithObject: true });
  assert.equal(info.width, width);
  assert.equal(info.height, height);
  const scale = cap / Math.max(width, height);
  const outputWidth = Math.max(1, Math.round(width * scale));
  const outputHeight = Math.max(1, Math.round(height * scale));
  // Albedo at zero alpha is irrelevant to glTF's masked/blended color maps.
  // Preserve its visible color by weighting RGB before dividing by filtered opacity.
  const pixels = resamplePixels(data, width, height, info.channels, outputWidth, outputHeight,
    color ? "color" : role, role === "color-alpha");
  const pipeline = sharp(pixels, { raw: { width: outputWidth, height: outputHeight, channels: info.channels } });
  const payload = await encode(pipeline, image.mimeType).toBuffer();
  return { width, height, outputWidth, outputHeight, payload };
}
