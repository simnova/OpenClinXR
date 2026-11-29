import assert from "node:assert/strict";
import { decodedView, loadSharp, MESHOPT } from "./glb.mjs";
import { resamplePixels } from "./resample.mjs";

const colorKeys = new Set(["baseColorTexture", "diffuseTexture", "emissiveTexture",
  "specularColorTexture", "sheenColorTexture"]);
const alphaColorKeys = new Set(["baseColorTexture", "diffuseTexture"]);
const normalKeys = new Set(["normalTexture", "clearcoatNormalTexture", "detailNormalTexture", "bodyDetailNormalTexture"]);
const dataKeys = new Set(["metallicRoughnessTexture", "occlusionTexture", "curvatureTexture", "clearcoatTexture",
  "clearcoatRoughnessTexture", "thicknessTexture", "transmissionTexture", "anisotropyTexture",
  "sheenRoughnessTexture", "specularTexture", "iridescenceTexture", "iridescenceThicknessTexture",
  "diffuseTransmissionTexture"]);
let sharp;

function findRoles(doc) {
  const images = new Map();
  function walk(value, usesAlpha) {
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      if (key.endsWith("Texture") && Number.isInteger(item?.index)) {
        const texture = doc.textures?.[item.index];
        assert.ok(texture, "Material texture index points outside the GLB");
        const candidates = [texture.source, ...Object.values(texture.extensions ?? {}).map(x => x.source)];
        const role = colorKeys.has(key) ? (usesAlpha && alphaColorKeys.has(key) ? "color-alpha" : "color")
          : normalKeys.has(key) ? "normal" : dataKeys.has(key) ? "data" : "unknown";
        for (const id of candidates) {
          if (!Number.isInteger(id)) continue;
          assert.ok(doc.images?.[id], "Texture source points outside the GLB");
          if (!images.has(id)) images.set(id, new Set());
          images.get(id).add(role);
        }
      } else {
        walk(item, usesAlpha);
      }
    }
  }
  for (const material of doc.materials ?? []) {
    walk(material, material.alphaMode === "MASK" || material.alphaMode === "BLEND");
  }
  return images;
}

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

export async function prepareTextures(source, replacements, tier) {
  if (tier.textureMax === 0 && !Object.keys(tier.textureMaxByImage ?? {}).length) return [];
  const usage = findRoles(source.doc);
  const imageViews = (source.doc.images ?? []).filter(image => image.bufferView !== undefined).map(image => image.bufferView);
  const accessors = new Set(source.doc.accessors.flatMap(a => [
    a.bufferView, a.sparse?.indices.bufferView, a.sparse?.values.bufferView,
  ]));
  for (const mesh of source.doc.meshes) for (const primitive of mesh.primitives) {
    accessors.add(primitive.extensions?.KHR_draco_mesh_compression?.bufferView);
  }
  const result = [];
  for (const [id, image] of (source.doc.images ?? []).entries()) {
    const entry = { id, name: image.name };
    const view = source.doc.bufferViews[image.bufferView];
    const roles = usage.get(id);
    const cap = tier.textureMaxByImage?.[id] ?? tier.textureMax;
    if (cap === 0 || tier.textureKeepImageIndices?.includes(id)) {
      result.push({ ...entry, reason: "retained-by-profile" }); continue;
    }
    if (!view || view.extensions?.[MESHOPT] || accessors.has(image.bufferView)
      || imageViews.filter(other => other === image.bufferView).length !== 1
      || (image.mimeType !== "image/png" && image.mimeType !== "image/jpeg")) {
      result.push({ ...entry, reason: "unsupported-image-storage" }); continue;
    }
    if (roles?.size !== 1 || roles.has("unknown")) {
      result.push({ ...entry, reason: "unknown-or-mixed-texture-roles" }); continue;
    }
    const [role] = roles;
    const original = decodedView(source, image.bufferView);
    const { payload, ...dimensions } = await downsample(original, image, cap, role);
    if (payload && payload.length < original.length) {
      replacements.set(image.bufferView, { raw: payload });
      result.push({ ...entry, ...dimensions, role, cap, beforeBytes: original.length, afterBytes: payload.length });
    } else {
      result.push({ ...entry, role, ...dimensions, reason: dimensions.reason ?? "resized-payload-not-smaller" });
    }
  }
  return result;
}
