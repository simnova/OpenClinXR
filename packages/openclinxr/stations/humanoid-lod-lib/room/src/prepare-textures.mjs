// Texture preparation for one room tier: classify every image's role from
// the materials that use it and downsample the capped ones. Split from the
// room builder; the downsampling itself lives in
// @station-humanoid-lod-lib/textures.
import assert from "node:assert/strict";
import { decodedView, MESHOPT } from "@station-humanoid-lod-lib/glb";
import { downsample } from "@station-humanoid-lod-lib/textures";

const colorKeys = new Set(["baseColorTexture", "diffuseTexture", "emissiveTexture",
  "specularColorTexture", "sheenColorTexture"]);
const alphaColorKeys = new Set(["baseColorTexture", "diffuseTexture"]);
const normalKeys = new Set(["normalTexture", "clearcoatNormalTexture", "detailNormalTexture", "bodyDetailNormalTexture"]);
const dataKeys = new Set(["metallicRoughnessTexture", "occlusionTexture", "curvatureTexture", "clearcoatTexture",
  "clearcoatRoughnessTexture", "thicknessTexture", "transmissionTexture", "anisotropyTexture",
  "sheenRoughnessTexture", "specularTexture", "iridescenceTexture", "iridescenceThicknessTexture",
  "diffuseTransmissionTexture"]);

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
