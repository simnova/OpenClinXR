import assert from "node:assert/strict";
import { dependency, digest } from "./gltf.mjs";

const sharp = dependency("sharp");
const formats = {
  png: "image/png", jpeg: "image/jpeg", webp: "image/webp",
};
const roles = {
  map: ["pbrMetallicRoughness", "baseColorTexture"],
  normalMap: ["normalTexture"],
  roughnessMap: ["pbrMetallicRoughness", "metallicRoughnessTexture"],
  metalnessMap: ["pbrMetallicRoughness", "metallicRoughnessTexture"],
  aoMap: ["occlusionTexture"],
  emissiveMap: ["emissiveTexture"],
};

function resolveImage(asset, texture) {
  const value = asset.doc.textures[texture];
  assert.ok(value, `Missing glTF texture ${texture}`);
  const imageIndex = value.extensions?.EXT_texture_webp?.source
    ?? value.extensions?.EXT_texture_avif?.source
    ?? value.extensions?.KHR_texture_basisu?.source ?? value.source;
  const image = asset.doc.images[imageIndex];
  assert.ok(image, "Missing glTF image.");
  if (image.bufferView !== undefined) return { imageIndex, image, data: asset.viewData(image.bufferView) };
  const encoded = image.uri?.match(/^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i);
  assert.ok(encoded, "Detail source must use embedded GLB images.");
  return { imageIndex, image: { ...image, mimeType: encoded[1].toLowerCase() }, data: Buffer.from(encoded[2], "base64") };
}

function textureExtensions(value, path = []) {
  const results = [];
  for (const [key, child] of Object.entries(value ?? {})) {
    if (child && typeof child === "object") {
      const childPath = [...path, key];
      if (key.endsWith("Texture") && Number.isInteger(child.index)) results.push([childPath.join("."), child.index]);
      else results.push(...textureExtensions(child, childPath));
    }
  }
  return results;
}

export function collectImages(source, room, materials) {
  const available = new Map();
  for (const [name, entry] of materials) {
    const materialIndex = source.doc.materials.indexOf(entry.material);
    const roomMaterial = room.doc.materials[materialIndex];
    assert.ok(materialIndex >= 0 && roomMaterial?.name === entry.material.name,
      `Room material missing: ${entry.material.name}`);
    const refs = {};
    for (const [slot, path] of Object.entries(roles)) {
      const ref = path.reduce((parent, key) => parent?.[key], entry.material);
      if (!ref) continue;
      const roomRef = path.reduce((parent, key) => parent?.[key], roomMaterial);
      assert.ok(Number.isInteger(roomRef?.index), `Room material texture missing: ${name} ${slot}`);
      const image = resolveImage(source, ref.index);
      const existing = resolveImage(room, roomRef.index);
      if (image.data.equals(existing.data)) continue;
      assert.ok(Object.values(formats).includes(image.image.mimeType),
        `Cannot restore ${name} ${slot} from ${image.image.mimeType}. Decode it to embedded PNG/JPEG/WebP first.`);
      if (!available.has(image.imageIndex)) available.set(image.imageIndex, image);
      refs[slot] = { ...ref, imageIndex: image.imageIndex };
    }
    const roomExtensions = new Map(textureExtensions(roomMaterial.extensions));
    for (const [extensionSlot, texture] of textureExtensions(entry.material.extensions)) {
      const native = resolveImage(source, texture);
      const roomTexture = roomExtensions.get(extensionSlot);
      assert.ok(Number.isInteger(roomTexture), `Room extension texture missing: ${extensionSlot}`);
      const reduced = resolveImage(room, roomTexture);
      assert.ok(native.data.equals(reduced.data), `Room overrides <${extensionSlot}> on ${name}; keep this extension image at index ${native.imageIndex} native in the room tier.`);
    }
    assert.ok(!entry.material.extensions?.KHR_materials_unlit || !Object.keys(refs).length,
      `Cannot upgrade unlit material ${name} with the PBR regional sampler.`);
    entry.refs = refs;
  }
  return available;
}

export async function inspectImages(images) {
  for (const image of images.values()) {
    const metadata = await sharp(image.data).metadata();
    assert.equal(formats[metadata.format], image.image.mimeType, "Embedded texture MIME does not match its bytes.");
    assert.ok(metadata.width > 0 && metadata.height > 0);
    image.metadata = metadata;
  }
}

function gridCoverage(entry, source, gridSize, cells) {
  for (const { ids, attributes } of entry.selections) {
    const uv = source.accessor(attributes.TEXCOORD_0);
    assert.equal(uv.signature[0], "VEC2");
    for (let j = 0; j < ids.length; j += 3) {
      const u0 = uv.get(ids[j]), u1 = uv.get(ids[j + 1]), u2 = uv.get(ids[j + 2]);
      const v0 = uv.get(ids[j], 1), v1 = uv.get(ids[j + 1], 1), v2 = uv.get(ids[j + 2], 1);
      const minU = Math.min(u0, u1, u2), maxU = Math.max(u0, u1, u2);
      const minV = Math.min(v0, v1, v2), maxV = Math.max(v0, v1, v2);
      if (![minU, maxU, minV, maxV].every(n => n >= 0 && n < 1)) return false;
      for (let row = Math.floor(minV * gridSize); row <= Math.floor(maxV * gridSize); row++) {
        for (let column = Math.floor(minU * gridSize); column <= Math.floor(maxU * gridSize); column++) {
          cells.add(row * gridSize + column);
        }
      }
    }
  }
  return true;
}

function candidateLayout(group, source, images) {
  const dimensions = group.images.map(i => images.get(i).metadata);
  const { width: sourceSize } = dimensions[0];
  const gridSize = Math.min(sourceSize / 128, 32);
  if (![4, 8, 16, 32].includes(gridSize) || dimensions.some(meta => meta.format !== "png"
    || meta.width !== sourceSize || meta.height !== sourceSize || meta.depth !== "uchar"
    || ![3, 4].includes(meta.channels) || meta.space !== "srgb" || meta.orientation > 1)) return;
  for (const entry of group.entries) for (const ref of Object.values(entry.refs)) {
    const texture = source.doc.textures[ref.index];
    const sampler = source.doc.samplers?.[texture.sampler];
    // The apron copies RepeatWrapping samples. Direct mode retains other stock addressing/UV transforms.
    if ((ref.texCoord ?? 0) !== 0 || ref.extensions?.KHR_texture_transform
      || (sampler?.wrapS ?? 10497) !== 10497 || (sampler?.wrapT ?? 10497) !== 10497
      || (sampler?.minFilter !== undefined && sampler.minFilter !== 9987)
      || (sampler?.magFilter !== undefined && sampler.magFilter !== 9729)) return;
  }
  if (group.entries.some(entry => entry.selections.some(selection => selection.attributes.TEXCOORD_0 === undefined))) return;
  const cells = new Set();
  if (!group.entries.every(entry => gridCoverage(entry, source, gridSize, cells))) return;
  const coreSize = sourceSize / gridSize;
  const padding = 16;
  const stride = coreSize + padding * 2;
  const used = [...cells].sort((a, b) => a - b);
  const columns = Math.ceil(Math.sqrt(used.length)), rows = Math.ceil(used.length / columns);
  const atlasWidth = columns * stride, atlasHeight = rows * stride;
  if (atlasWidth * atlasHeight >= sourceSize * sourceSize * .9) return;
  const tileIndices = Array(gridSize * gridSize).fill(-1);
  for (const [i, cell] of used.entries()) tileIndices[cell] = i;
  return { sourceSize, gridSize, coreSize, padding, stride, atlasWidth, atlasHeight, tileIndices };
}

export function mapGroups(source, materials, images) {
  const groups = new Map();
  for (const entry of materials.values()) {
    const used = [...new Set(Object.values(entry.refs).map(ref => ref.imageIndex))].sort((a, b) => a - b);
    if (!used.length) continue;
    const key = used.join("-");
    if (!groups.has(key)) groups.set(key, { images: used, entries: [], layout: undefined });
    groups.get(key).entries.push(entry);
    entry.group = key;
  }
  for (const group of groups.values()) group.layout = candidateLayout(group, source, images);
  return groups;
}

function composeTiles(source, channels, layout) {
  const { sourceSize, gridSize, coreSize, padding, stride, atlasWidth, atlasHeight, tileIndices } = layout;
  const columns = atlasWidth / stride;
  const atlas = Buffer.alloc(atlasWidth * atlasHeight * channels);
  for (const [cell, packed] of tileIndices.entries()) {
    if (packed < 0) continue;
    const x = cell % gridSize * coreSize - padding, y = Math.floor(cell / gridSize) * coreSize - padding;
    const tileX = packed % columns * stride, tileY = Math.floor(packed / columns) * stride;
    for (let row = 0; row < stride; row++) {
      const sourceRow = (y + row + sourceSize) % sourceSize * sourceSize;
      const left = (x + sourceSize) % sourceSize;
      const first = Math.min(stride, sourceSize - left);
      const atlasAt = ((tileY + row) * atlasWidth + tileX) * channels;
      source.copy(atlas, atlasAt, (sourceRow + left) * channels, (sourceRow + left + first) * channels);
      source.copy(atlas, atlasAt + first * channels, sourceRow * channels, (sourceRow + stride - first) * channels);
    }
    for (let row = 0; row < coreSize; row++) {
      const sourceAt = ((y + padding + row) * sourceSize + x + padding) * channels;
      const destAt = ((tileY + padding + row) * atlasWidth + tileX + padding) * channels;
      assert.ok(atlas.subarray(destAt, destAt + coreSize * channels)
        .equals(source.subarray(sourceAt, sourceAt + coreSize * channels)), "Copied tile core differs.");
    }
  }
  return atlas;
}

const colorChunks = new Set(["iCCP", "sRGB", "cHRM", "gAMA", "cICP"]);

function pngChunks(png) {
  const result = [];
  for (let offset = 8; offset < png.length;) {
    const end = offset + png.readUInt32BE(offset) + 12;
    assert.ok(end <= png.length);
    result.push({ type: png.toString("ascii", offset + 4, offset + 8), data: png.subarray(offset, end) });
    offset = end;
  }
  assert.equal(result[0].type, "IHDR");
  assert.equal(result.at(-1).type, "IEND");
  return result;
}

function retainPngColorChunks(native, encoded) {
  const profile = pngChunks(native).filter(chunk => colorChunks.has(chunk.type));
  const [header, ...rest] = pngChunks(encoded).filter(chunk => !colorChunks.has(chunk.type));
  return Buffer.concat([encoded.subarray(0, 8), header.data,
    ...profile.map(chunk => chunk.data), ...rest.map(chunk => chunk.data)]);
}

export async function encodeGroup(group, images) {
  const output = [];
  for (const imageIndex of group.images) {
    const image = images.get(imageIndex);
    const layout = group.layout;
    let { width, height } = image.metadata;
    let data = image.data;
    if (layout) {
      const decoded = await sharp(image.data, { ignoreIcc: true }).raw().toBuffer({ resolveWithObject: true });
      const { channels } = decoded.info;
      assert.equal(channels, image.metadata.channels);
      const atlas = composeTiles(decoded.data, channels, layout);
      width = layout.atlasWidth;
      height = layout.atlasHeight;
      data = await sharp(atlas, { raw: { width, height, channels } })
        .png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
      data = retainPngColorChunks(image.data, data);
      const written = await sharp(data, { ignoreIcc: true }).raw().toBuffer();
      assert.ok(written.equals(atlas), "Encoded detail atlas did not preserve raw texels.");
      // An atlas is selected only when it reduces both texture allocation and transmitted bytes.
      if (data.length >= image.data.length) {
        group.layout = undefined;
        return encodeGroup(group, images);
      }
    }
    output.push({ imageIndex, data, width, height, mimeType: image.image.mimeType,
      name: image.image.name, sourceBytes: image.data.length, sourceSha256: digest(image.data) });
  }
  return output;
}
