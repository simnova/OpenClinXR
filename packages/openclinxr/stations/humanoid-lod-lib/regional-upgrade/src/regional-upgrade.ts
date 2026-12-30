/**
 * Regional (face) texture upgrade application, extracted from
 * `@openclinxr/station-humanoid-lod` (RI24): the owner publishes it from
 * its entry, and this part's own test exercises the corrupt-bundle
 * refusal through this public entry.
 */

import {
  ClampToEdgeWrapping, DataTexture, LinearFilter, LinearMipmapLinearFilter, Mesh, MeshStandardMaterial,
  NearestFilter, NoColorSpace, RGBAFormat, ShaderChunk, SRGBColorSpace, Texture, UnsignedByteType, Vector2, Vector3, Vector4,
  type Material,
} from "three";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";

const channels = ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap"] as const;
const auxiliaryChunks = {
  roughnessMap: ["roughnessmap_fragment", "vRoughnessMapUv"],
  metalnessMap: ["metalnessmap_fragment", "vMetalnessMapUv"],
  aoMap: ["aomap_fragment", "vAoMapUv"],
  emissiveMap: ["emissivemap_fragment", "vEmissiveMapUv"],
} as const;
type Channel = typeof channels[number];
type MapEntry = { id: string; bytes: number; offset: number; mimeType: string; sha256: string; width: number; height: number };
type Binding = { material: string; maps: Partial<Record<Channel, string>>; uvRect: [number, number, number, number];
  blend: "rest-head" | "rest-region" | "all"; tileLayout?: string; meshNames?: string[];
  restRegion?: { min: [number, number, number]; max: [number, number, number]; feather: [number, number, number] } };
type TileLayout = { sourceSize: number; gridSize: number; coreSize: number; padding: number; stride: number;
  atlasWidth: number; atlasHeight: number; tileIndices: number[] };
type Bundle = { version: 1; maps: MapEntry[]; bindings: Binding[]; tileLayouts?: Record<string, TileLayout>;
  headBlend: { minY: number; maxY: number; minAbsX: number; maxAbsX: number } };
const attached = new WeakSet<GLTF>();
/** Upload inputs and a temporary material swap for renderer prewarming. */
export type RegionalPreparation = {
  textures: readonly Texture[];
  withMaterials<T>(operation: () => T): T;
};

function readBundle(input: ArrayBuffer) {
  if (input.byteLength < 8 || new TextDecoder().decode(new Uint8Array(input, 0, 4)) !== "W2F1") {
    throw new Error("Expected a W2F1 face upgrade");
  }
  const size = new DataView(input).getUint32(4, true);
  if (size < 2 || size > input.byteLength - 8) throw new Error("Invalid face upgrade manifest length");
  const manifest = JSON.parse(new TextDecoder().decode(new Uint8Array(input, 8, size))) as Bundle;
  const payload = 8 + size;
  const ids = new Set<string>();
  const maps = new Map<string, MapEntry>();
  if (manifest.version !== 1 || !manifest.maps?.length || !manifest.bindings?.length) {
    throw new Error("Unsupported or empty face upgrade manifest");
  }
  for (const value of manifest.maps) {
    if (typeof value.id !== "string" || !value.id || ids.has(value.id) ||
      !Number.isSafeInteger(value.offset) || value.offset < 0 ||
      !Number.isSafeInteger(value.bytes) || value.bytes < 1 || value.bytes > input.byteLength - payload - value.offset ||
      !["image/png", "image/jpeg", "image/webp"].includes(value.mimeType) || !/^[a-f0-9]{64}$/.test(value.sha256) ||
      !Number.isInteger(value.width) || value.width < 1 || !Number.isInteger(value.height) || value.height < 1) {
      throw new Error("Invalid regional upgrade image entry");
    }
    ids.add(value.id);
    maps.set(value.id, value);
  }
  const ranges = [...maps.values()].sort((a, b) => a.offset - b.offset);
  let nextOffset = 0;
  for (const value of ranges) {
    if (value.offset !== nextOffset) throw new Error("Face upgrade payload ranges must be contiguous");
    nextOffset += value.bytes;
  }
  if (payload + nextOffset !== input.byteLength) throw new Error("Unregistered face upgrade payload bytes");
  const used = new Map<string, boolean>();
  const targets = new Set<string>();
  for (const binding of manifest.bindings) {
    const { material, uvRect, blend, maps: refs } = binding;
    if (typeof material !== "string" || !material || targets.has(material) || !Array.isArray(uvRect) ||
      uvRect.length !== 4 || uvRect.some((uv) => !Number.isFinite(uv) || uv < 0 || uv > 1) ||
      uvRect[0] >= uvRect[2] || uvRect[1] >= uvRect[3] ||
      !["all", "rest-head", "rest-region"].includes(blend) || !refs || !Object.keys(refs).length) {
      throw new Error("Invalid face upgrade material binding");
    }
    if (binding.meshNames !== undefined && (!Array.isArray(binding.meshNames) || !binding.meshNames.length ||
      binding.meshNames.some((name) => typeof name !== "string" || !name))) {
      throw new Error("Invalid regional upgrade mesh selectors");
    }
    if (blend === "rest-region") {
      const { min, max, feather } = binding.restRegion ?? {};
      if (!min || !max || !feather || ![min, max, feather].every((vec) =>
        Array.isArray(vec) && vec.length === 3 && vec.every(Number.isFinite)) ||
        min.some((low, i) => max[i]! <= low || feather[i]! < 0 || feather[i]! > (max[i]! - low) / 2)) {
        throw new Error("Invalid regional upgrade rest bounds");
      }
    }
    targets.add(material);
    for (const [channel, id] of Object.entries(refs)) {
      if (!channels.includes(channel as Channel) || !maps.has(id)) throw new Error("Unknown face upgrade map reference");
      const srgb = channel === "map" || channel === "emissiveMap";
      if (used.has(id) && used.get(id) !== srgb) throw new Error("Face upgrade roles disagree on PNG color space");
      used.set(id, srgb);
    }
  }
  if (used.size !== maps.size) throw new Error("Face upgrade contains unreferenced PNGs");
  for (const { tileLayout, maps: refs } of manifest.bindings) {
    if (!tileLayout) continue;
    const tile = manifest.tileLayouts?.[tileLayout];
    if (!tile) throw new Error("Missing face tile layout");
    const { sourceSize, gridSize, coreSize, padding, stride, atlasWidth, atlasHeight, tileIndices } = tile;
    const dimensions = [sourceSize, gridSize, coreSize, padding, stride, atlasWidth, atlasHeight];
    if (dimensions.some((value) => !Number.isSafeInteger(value) || value < 1) ||
      sourceSize !== gridSize * coreSize || stride !== coreSize + 2 * padding ||
      atlasWidth % stride || atlasHeight % stride || atlasWidth / stride > 255 || atlasHeight / stride > 255 ||
      !Array.isArray(tileIndices) || tileIndices.length !== gridSize * gridSize) {
      throw new Error("Invalid face tile layout");
    }
    const slots = atlasWidth * atlasHeight / (stride * stride);
    const usedTiles = tileIndices.filter((index) => index !== -1);
    if (usedTiles.some((index) => !Number.isInteger(index) || index < 0 || index >= slots) ||
      new Set(usedTiles).size !== usedTiles.length) throw new Error("Invalid face tile lookup entries");
    for (const id of Object.values(refs)) {
      const map = maps.get(id)!;
      if (map.width !== atlasWidth || map.height !== atlasHeight) throw new Error("Face PNG does not match its tile layout");
    }
  }
  if (manifest.bindings.some(({ blend }) => blend === "rest-head")) {
    const { minY, maxY, minAbsX, maxAbsX } = manifest.headBlend ?? {};
    if (![minY, maxY, minAbsX, maxAbsX].every(Number.isFinite) ||
      minY >= maxY || minAbsX < 0 || minAbsX >= maxAbsX) throw new Error("Invalid face upgrade rest-space bounds");
  }
  return { manifest, payload, used };
}

function sampleExpression(sampler: string, uv: string, base: string) {
  return `faceMixMap(${base}, ${sampler}, ${uv}, faceRegionWeight)`;
}

function replaceOnce(source: string, marker: string, replacement: string) {
  if (source.split(marker).length !== 2) throw new Error("Changed Three face-upgrade shader marker: " + marker);
  return source.replace(marker, () => replacement);
}

const weightCode = `float faceMask() {
  #ifdef FACE_REST_HEAD
    return smoothstep(uFaceHead.x, uFaceHead.y, vFaceRestPosition.y)
      * (1.0 - smoothstep(uFaceHead.z, uFaceHead.w, abs(vFaceRestPosition.x)));
  #elif defined(LOD_REST_REGION)
    vec3 fade = max(uRegionFeather, vec3(1e-7));
    vec3 lower = smoothstep(uRegionMin, uRegionMin + fade, vFaceRestPosition);
    vec3 upper = 1.0 - smoothstep(uRegionMax - fade, uRegionMax, vFaceRestPosition);
    vec3 weight = lower * upper;
    return weight.x * weight.y * weight.z;
  #else
    return 1.0;
  #endif
}
vec4 faceMixMap(vec4 original, sampler2D regional, vec2 sourceUv, float regionWeight) {
  #ifdef FACE_TILED
    float gridSize = uFaceTile.x;
    float coreSize = uFaceTile.y;
    float padding = uFaceTile.z;
    float stride = uFaceTile.w;
    float sourceSize = gridSize * coreSize;
    // Derivatives are taken before lookup and branching so discontinuous tile addresses do not inflate mip levels.
    vec2 dx = dFdx(sourceUv) * sourceSize;
    vec2 dy = dFdy(sourceUv) * sourceSize;
    vec2 cell = min(floor(sourceUv * gridSize), vec2(gridSize - 1.0));
    if (regionWeight > 0.0 && all(greaterThanEqual(sourceUv, vec2(0.0)))
      && all(lessThanEqual(sourceUv, vec2(1.0)))) {
      vec2 encoded = floor(texelFetch(uFaceLookup, ivec2(cell), 0).rg * 255.0 + 0.5);
      if (encoded.x > 0.0) {
        vec2 origin = (encoded - 1.0) * stride + padding;
        vec2 regionalUv = (origin + sourceUv * sourceSize - cell * coreSize) / uFaceAtlas;
        // Fade to the base before hardware mip levels can filter across another tile.
        float footprint = max(length(dx), length(dy));
        float fineWeight = regionWeight * (1.0 - smoothstep(padding * 0.5, padding, footprint));
        if (fineWeight > 0.0) {
          return mix(original, textureGrad(regional, regionalUv, dx / uFaceAtlas, dy / uFaceAtlas), fineWeight);
        }
      }
    }
  #else
    vec2 regionalUv = (sourceUv - uFaceRect.xy) / uFaceRect.zw;
    vec2 dx = dFdx(regionalUv);
    vec2 dy = dFdy(regionalUv);
    if (regionWeight > 0.0 && all(greaterThanEqual(regionalUv, vec2(0.0)))
      && all(lessThanEqual(regionalUv, vec2(1.0)))) {
      return mix(original, textureGrad(regional, regionalUv, dx, dy), regionWeight);
    }
  #endif
  return original;
}`;

function makeLookup(layout: TileLayout) {
  const bytes = new Uint8Array(layout.tileIndices.length * 4);
  const columns = layout.atlasWidth / layout.stride;
  for (const [cell, index] of layout.tileIndices.entries()) {
    if (index < 0) continue;
    bytes[cell * 4] = index % columns + 1;
    bytes[cell * 4 + 1] = Math.floor(index / columns) + 1;
  }
  const texture = new DataTexture(bytes, layout.gridSize, layout.gridSize, RGBAFormat, UnsignedByteType);
  texture.magFilter = texture.minFilter = NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

function sharesSampler(left: Texture, right: Texture) {
  return left === right || (left.source === right.source && left.mipmaps.length === 0 && right.mipmaps.length === 0
    && left.mapping === right.mapping && left.wrapS === right.wrapS && left.wrapT === right.wrapT
    && left.magFilter === right.magFilter && left.minFilter === right.minFilter && left.anisotropy === right.anisotropy
    && left.flipY === right.flipY && left.generateMipmaps === right.generateMipmaps
    && left.premultiplyAlpha === right.premultiplyAlpha && left.unpackAlignment === right.unpackAlignment
    && left.type === right.type && left.format === right.format && left.internalFormat === right.internalFormat
    && left.colorSpace === right.colorSpace);
}

function install(material: MeshStandardMaterial, binding: Binding, manifest: Bundle,
  textures: Map<string, Texture>, lookups: Map<string, DataTexture>) {
  const head = manifest.headBlend;
  const tile = binding.tileLayout ? manifest.tileLayouts![binding.tileLayout] : undefined;
  const lookup = binding.tileLayout ? lookups.get(binding.tileLayout) : undefined;
  const tileSettings = tile && new Vector4(tile.gridSize, tile.coreSize, tile.padding, tile.stride);
  const atlasSize = tile && new Vector2(tile.atlasWidth, tile.atlasHeight);
  const before = material.onBeforeCompile;
  const beforeKey = material.customProgramCacheKey;
  const previousKey = beforeKey.call(material);
  const installed = channels.filter((key) => binding.maps[key]);
  // glTF roughness, metalness and occlusion often share the same packed source image.
  const samplerByImage = new Map([...new Set(installed.map((channel) => binding.maps[channel]!))]
    .map((id, i) => [id, "uFace_" + i]));
  const samplerFor = (channel: Channel) => samplerByImage.get(binding.maps[channel]!)!;
  const originalFor = (channel: Channel) =>
    installed.find((candidate) => sharesSampler(material[candidate]!, material[channel]!)) ?? channel;
  const originalSample = (channel: Channel, uv: string) => `texture2D( ${originalFor(channel)}, ${uv} )`;
  const bounds = new Vector4(binding.uvRect[0], binding.uvRect[1],
    binding.uvRect[2] - binding.uvRect[0], binding.uvRect[3] - binding.uvRect[1]);
  const headBounds = binding.blend === "rest-head"
    ? new Vector4(head.minY, head.maxY, head.minAbsX, head.maxAbsX) : null;
  const region = binding.restRegion;
  const restRegion = binding.blend === "rest-region" && region ? {
    min: new Vector3(...region.min), max: new Vector3(...region.max), feather: new Vector3(...region.feather),
  } : null;
  material.onBeforeCompile = function(shader, renderer) {
    before.call(this, shader, renderer);
    shader.uniforms["uFaceRect"] = { value: bounds };
    if (lookup) {
      shader.uniforms["uFaceLookup"] = { value: lookup };
      shader.uniforms["uFaceTile"] = { value: tileSettings };
      shader.uniforms["uFaceAtlas"] = { value: atlasSize };
    }
    if (headBounds) shader.uniforms["uFaceHead"] = { value: headBounds };
    if (restRegion) {
      shader.uniforms["uRegionMin"] = { value: restRegion.min };
      shader.uniforms["uRegionMax"] = { value: restRegion.max };
      shader.uniforms["uRegionFeather"] = { value: restRegion.feather };
    }
    if (headBounds || restRegion) {
      shader.vertexShader = replaceOnce(shader.vertexShader, "#include <common>",
        "#include <common>\nvarying vec3 vFaceRestPosition;");
      shader.vertexShader = replaceOnce(shader.vertexShader, "#include <begin_vertex>",
        "#include <begin_vertex>\nvFaceRestPosition = position;");
    }
    for (const [image, sampler] of samplerByImage) shader.uniforms[sampler] = { value: textures.get(image) };
    shader.fragmentShader = replaceOnce(shader.fragmentShader, "#include <common>", [
      "#include <common>", "uniform vec4 uFaceRect;",
      ...(headBounds || restRegion ? ["varying vec3 vFaceRestPosition;"] : []),
      ...(headBounds ? ["#define FACE_REST_HEAD", "uniform vec4 uFaceHead;"] : []),
      ...(restRegion ? ["#define LOD_REST_REGION", "uniform vec3 uRegionMin;", "uniform vec3 uRegionMax;", "uniform vec3 uRegionFeather;"] : []),
      ...(lookup ? ["#define FACE_TILED", "uniform sampler2D uFaceLookup;", "uniform vec4 uFaceTile;", "uniform vec2 uFaceAtlas;"] : []),
      ...[...samplerByImage.values()].map((sampler) => "uniform sampler2D " + sampler + ";"),
      weightCode,
    ].join("\n"));
    const mapChunk = installed.includes("map") ? replaceOnce(ShaderChunk.map_fragment, "texture2D( map, vMapUv )",
      sampleExpression(samplerFor("map"), "vMapUv", originalSample("map", "vMapUv"))) : "#include <map_fragment>";
    shader.fragmentShader = replaceOnce(shader.fragmentShader, "#include <map_fragment>",
      "float faceRegionWeight = faceMask();\n" + mapChunk);
    if (installed.includes("normalMap")) {
      const sample = "texture2D( normalMap, vNormalMapUv )";
      // The chunk uses the same texel for either object-space or tangent-space mode.
      const normalChunk = ShaderChunk.normal_fragment_maps.replaceAll(sample,
        sampleExpression(samplerFor("normalMap"), "vNormalMapUv", originalSample("normalMap", "vNormalMapUv")));
      if (normalChunk === ShaderChunk.normal_fragment_maps) throw new Error("Changed Three normal-map shader marker");
      shader.fragmentShader = replaceOnce(shader.fragmentShader, "#include <normal_fragment_maps>", normalChunk);
    }
    for (const channel of Object.keys(auxiliaryChunks) as (keyof typeof auxiliaryChunks)[]) {
      if (!installed.includes(channel)) continue;
      const [chunk, uv] = auxiliaryChunks[channel];
      const sample = `texture2D( ${channel}, ${uv} )`;
      shader.fragmentShader = replaceOnce(shader.fragmentShader, `#include <${chunk}>`,
        replaceOnce(ShaderChunk[chunk], sample, sampleExpression(samplerFor(channel), uv, originalSample(channel, uv))));
    }
  };
  material.customProgramCacheKey = () => previousKey + "|humanoid-lod-region-v1:" + binding.blend + ":" + Boolean(lookup) + ":" + installed.map((channel) => channel + "=" + samplerFor(channel) + "/" + originalFor(channel)).join(",");
  material.needsUpdate = true;
}

async function digest(buffer: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", buffer)),
    (value) => value.toString(16).padStart(2, "0")).join("");
}

/** Stream a regional texture bundle onto the room actor and return its release handle. */
export async function applyRegionalUpgrade(
  gltf: GLTF,
  patchUrl: string | URL,
  options: {
    signal?: AbortSignal;
    expectedSha256?: string;
    prepare?: (details: RegionalPreparation) => Promise<unknown>;
  } = {},
) {
  if (attached.has(gltf)) throw new Error("Face upgrade is already attached");
  const start = performance.now();
  const response = await fetch(patchUrl, { signal: options.signal ?? null });
  if (!response.ok) throw new Error("Face upgrade HTTP " + response.status);
  const bytes = await response.arrayBuffer();
  const fetched = performance.now();
  if (options.expectedSha256 && await digest(bytes) !== options.expectedSha256) {
    throw new Error("Regional upgrade does not match the catalog hash");
  }
  options.signal?.throwIfAborted();
  const { manifest, payload, used } = readBundle(bytes);
  const meshMaterials = new Map<string, Set<MeshStandardMaterial>>();
  const meshes: Mesh[] = [];
  const meshName = (mesh: Mesh): string => {
    const sourceId = gltf.parser.associations.get(mesh)?.meshes;
    return sourceId === undefined ? mesh.name : gltf.parser.json.meshes[sourceId]?.name ?? mesh.name;
  };
  const matchesMesh = (mesh: Mesh, binding: Binding) => !binding.meshNames || binding.meshNames.includes(meshName(mesh));
  gltf.scene.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    meshes.push(node);
    const choices = Array.isArray(node.material) ? node.material : [node.material];
    for (const material of choices) {
      if (!(material instanceof MeshStandardMaterial)) continue;
      const matches = meshMaterials.get(material.name) ?? new Set<MeshStandardMaterial>();
      matches.add(material);
      meshMaterials.set(material.name, matches);
    }
  });
  const installations = manifest.bindings.flatMap((binding) => {
    const matches = meshMaterials.get(binding.material);
    if (!matches?.size) throw new Error("Face upgrade material not found: " + binding.material);
    return [...matches].map((material) => {
      if (Object.keys(binding.maps).some((key) => !material[key as Channel])) {
        throw new Error("Face upgrade incompatible with active material " + binding.material);
      }
      return { material, binding };
    });
  });
  const decoded = await Promise.allSettled(manifest.maps.map(async (entry) => {
    options.signal?.throwIfAborted();
    const encodedImage = bytes.slice(payload + entry.offset, payload + entry.offset + entry.bytes);
    if (entry.sha256 !== await digest(encodedImage)) throw new Error("Regional image hash mismatch: " + entry.id);
    const image = await createImageBitmap(new Blob([encodedImage], { type: entry.mimeType }), {
      colorSpaceConversion: "none", premultiplyAlpha: "none", imageOrientation: "none",
    });
    if (image.width !== entry.width || image.height !== entry.height) {
      image.close();
      throw new Error("Regional image dimensions mismatch: " + entry.id);
    }
    const texture = new Texture(image);
    texture.flipY = false;
    texture.generateMipmaps = true;
    texture.wrapS = texture.wrapT = ClampToEdgeWrapping;
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.colorSpace = used.get(entry.id) ? SRGBColorSpace : NoColorSpace;
    texture.needsUpdate = true;
    return [entry.id, texture] as const;
  }));
  const textures = new Map(decoded.flatMap((result) => result.status === "fulfilled" ? [result.value] : []));
  const replacements = new Map<MeshStandardMaterial, { variant: MeshStandardMaterial; binding: Binding }>();
  const swaps: { mesh: Mesh; original: Mesh["material"]; regional: Mesh["material"] }[] = [];
  const showRegional = () => {
    if (attached.has(gltf) || swaps.some(({ mesh, original }) => mesh.material !== original)) {
      throw new Error("The actor's materials changed during regional preparation");
    }
    for (const { mesh, regional } of swaps) mesh.material = regional;
  };
  const showOriginal = () => {
    for (const { mesh, original, regional } of swaps) if (mesh.material === regional) mesh.material = original;
  };
  const lookups = new Map<string, DataTexture>();
  let active = false;
  const dispose = () => {
    showOriginal();
    for (const { variant } of replacements.values()) variant.dispose();
    replacements.clear();
    if (active) attached.delete(gltf);
    active = false;
    for (const texture of textures.values()) {
      texture.dispose();
      (texture.image as ImageBitmap).close();
    }
    textures.clear();
    for (const texture of lookups.values()) texture.dispose();
    lookups.clear();
  };
  try {
    options.signal?.throwIfAborted();
    const failed = decoded.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    // A concurrent request could have attached while this bundle was decoding.
    if (attached.has(gltf)) throw new Error("Face upgrade is already attached");
    for (const { tileLayout } of manifest.bindings) {
      if (tileLayout && !lookups.has(tileLayout)) lookups.set(tileLayout, makeLookup(manifest.tileLayouts![tileLayout]!));
    }
    for (const { material, binding } of installations) {
      // Three retains uniform sets per material, so do not reuse a room material for a second program variant.
      const variant = material.clone();
      variant.onBeforeCompile = material.onBeforeCompile;
      const originalCacheKey = material.customProgramCacheKey.call(material);
      variant.customProgramCacheKey = () => originalCacheKey;
      install(variant, binding, manifest, textures, lookups);
      replacements.set(material, { variant, binding });
    }
    const touched = new Set<string>();
    for (const mesh of meshes) {
      const replaceMaterial = (material: Material) => {
        const replacement = material instanceof MeshStandardMaterial ? replacements.get(material) : undefined;
        if (!replacement || !matchesMesh(mesh, replacement.binding)) return material;
        touched.add(replacement.binding.material);
        return replacement.variant;
      };
      const original = mesh.material;
      if (Array.isArray(original)) {
        const regional = original.map(replaceMaterial);
        if (original.some((item, index) => item !== regional[index])) swaps.push({ mesh, original, regional });
      } else {
        const regional = replaceMaterial(original);
        if (regional !== original) swaps.push({ mesh, original, regional });
      }
    }
    if (touched.size !== manifest.bindings.length) throw new Error("A regional material binding selected no meshes");
    const decodedAt = performance.now();
    let prep: unknown;
    if (options.prepare) {
      let staging = true;
      try {
        prep = await options.prepare({
          textures: [...textures.values(), ...lookups.values()],
          withMaterials(operation) {
            if (!staging) throw new Error("Regional preparation has ended");
            options.signal?.throwIfAborted();
            showRegional();
            try { return operation(); }
            finally { showOriginal(); }
          },
        });
      } finally {
        staging = false;
      }
    }
    options.signal?.throwIfAborted();
    showRegional();
    attached.add(gltf);
    active = true;
    return { dispose, receipt: { bytes: bytes.byteLength, fetchMs: fetched - start, decodedMs: decodedAt - start,
      readyMs: performance.now() - start, prep, textures: manifest.maps.length, tileLookups: lookups.size,
      materials: installations.map(({ material, binding }) => ({ name: material.name, blend: binding.blend,
        channels: Object.keys(binding.maps), uvRect: binding.uvRect, tileLayout: binding.tileLayout })) } };
  } catch (error) {
    dispose();
    throw error;
  }
}
