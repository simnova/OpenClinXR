import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { describe, digest, openGlb } from "./gltf.mjs";
import { confirmSharedGraph, inspectRegion, selectRegion } from "./region-scene.mjs";
import { collectImages, encodeGroup, inspectImages, mapGroups } from "./textures.mjs";

async function publish(path, bytes) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.part`;
  try {
    await writeFile(temporary, bytes, { flag: "wx" });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function buildRegionDetail({ source: sourcePath, room: roomPath, profile, region: regionName, out }) {
  const region = selectRegion(typeof profile === "string" ? JSON.parse(await readFile(profile)) : profile, regionName);
  const [nativeBytes, roomBytes] = await Promise.all([readFile(sourcePath), readFile(roomPath)]);
  const source = openGlb(nativeBytes), room = openGlb(roomBytes);
  const unchangedAnimationAndBindAccessors = confirmSharedGraph(source, room);
  const materials = inspectRegion(source, room, region);
  const images = collectImages(source, room, materials);
  await inspectImages(images);
  const groups = mapGroups(source, materials, images);

  const manifest = { version: 1, tileLayouts: {}, maps: [], bindings: [] };
  const chunks = [], imagesReceipt = [], groupsReceipt = [];
  const directImageIds = new Map();
  let offset = 0;
  for (const [key, group] of groups) {
    const encoded = await encodeGroup(group, images);
    const layoutId = group.layout ? `atlas-${key}` : undefined;
    if (group.layout) manifest.tileLayouts[layoutId] = group.layout;
    const mapIds = new Map();
    groupsReceipt.push({ images: group.images, mode: layoutId ? "native-texel-atlas" : "embedded-original",
      layoutId, occupied: group.layout?.tileIndices.filter(index => index >= 0).length,
      sourceCells: group.layout ? group.layout.gridSize ** 2 : undefined });
    for (const entry of encoded) {
      const { imageIndex, data, width, height, mimeType, ...details } = entry;
      if (!layoutId && directImageIds.has(imageIndex)) {
        mapIds.set(imageIndex, directImageIds.get(imageIndex));
        continue;
      }
      const id = layoutId ? `${layoutId}-${imageIndex}` : `source-${imageIndex}`;
      mapIds.set(imageIndex, id);
      if (!layoutId) directImageIds.set(imageIndex, id);
      const sha256 = digest(data);
      manifest.maps.push({ id, offset, bytes: data.length, sha256, mimeType, width, height });
      imagesReceipt.push({ id, imageIndex, bytes: data.length, sha256, ...details, exactSourceFile: !layoutId });
      chunks.push(data);
      offset += data.length;
    }
    for (const entry of group.entries) {
      const maps = Object.fromEntries(Object.entries(entry.refs)
        .map(([slot, ref]) => [slot, mapIds.get(ref.imageIndex)]));
      manifest.bindings.push({
        material: entry.material.name, maps, uvRect: [0, 0, 1, 1],
        blend: entry.full ? "all" : "rest-region",
        ...(!entry.full && {
          restRegion: { min: region.min, max: region.max, feather: region.feather },
          ...(region.meshNames && { meshNames: region.meshNames }),
        }),
        ...(layoutId && { tileLayout: layoutId }),
      });
    }
  }
  const json = Buffer.from(JSON.stringify(manifest));
  let bundle;
  if (manifest.bindings.length) {
    const header = Buffer.alloc(8);
    header.write("W2F1");
    header.writeUInt32LE(json.length, 4);
    bundle = Buffer.concat([header, json, ...chunks]);
    assert.equal(bundle.length, 8 + json.length + offset);
    for (const map of manifest.maps) {
      const start = 8 + json.length + map.offset;
      assert.equal(digest(bundle.subarray(start, start + map.bytes)), map.sha256);
    }
  }
  await mkdir(out, { recursive: true });
  const bundlePath = join(out, "regional-detail.bin");
  const result = {
    version: 1, region, bundle: bundle ? describe(bundlePath, bundle) : null,
    source: describe(sourcePath, nativeBytes), room: describe(roomPath, roomBytes),
    roomPlusBundleBytes: roomBytes.length + (bundle?.length ?? 0),
    retainedTrianglesByMaterial: Object.fromEntries([...materials]
      .map(([name, entry]) => [name, entry.triangles])),
    retainedRegionGeometryAndMorphValuesExact: true, unchangedAnimationAndBindAccessors,
    bindings: manifest.bindings, textureGroups: groupsReceipt, images: imagesReceipt,
  };
  if (bundle) await publish(bundlePath, bundle);
  else await rm(bundlePath, { force: true });
  await publish(join(out, "manifest.json"), json);
  await publish(join(out, "receipt.json"), JSON.stringify(result, null, 2) + "\n");
  return result;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: {
    source: { type: "string" }, room: { type: "string" }, profile: { type: "string" },
    region: { type: "string" }, out: { type: "string" },
  } });
  for (const name of ["source", "room", "profile", "region", "out"]) assert.ok(values[name], `Required: --${name}`);
  const { bundle, retainedTrianglesByMaterial, textureGroups } = await buildRegionDetail(values);
  console.log(JSON.stringify({ bundle, retainedTrianglesByMaterial, textureGroups }, null, 2));
}
