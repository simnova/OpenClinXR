/**
 * guard-clip-graft.ts — byte-append graft for the guard-clip recipe (split from
 * add-missing-guard-clips.ts; one job: append animations without touching any existing BIN
 * byte or pre-existing JSON entry, and prove that preservation by re-parsing the output).
 */

import { createHash } from "node:crypto";
import type { GuardClipToAppend } from "./guard-clip-geometry.js";
import { type GlbAnimation, parseGlb, sanitise } from "./guard-clip-glb.js";

function align4(n: number): number { return (n + 3) & ~3; }

/**
 * Append animations to GLB bytes without touching any existing byte of the BIN buffer or any
 * pre-existing JSON entry. Refuses a clip name the file already carries. With `replace` set,
 * each named clip instead replaces the same-named animation entry in place (its old accessors
 * stay in the appended-prefix untouched; only that animation entry's channels/samplers change).
 * Names in `remove` have their animation entry spliced out (accessors stay orphaned in the
 * untouched prefix) — used when a replacement clip fails the recipe gates, so no stale clip
 * ships under the region's name.
 */
export function graftAnimationsToGlbBytes(
  inputBytes: Uint8Array,
  clips: readonly GuardClipToAppend[],
  replace: ReadonlySet<string>,
  remove: ReadonlySet<string> = new Set(),
): Uint8Array {
  const { json, bin } = parseGlb(inputBytes);
  const declaredBinLength = json.buffers[0]!.byteLength;
  const baseBin = bin.subarray(0, declaredBinLength);
  const nodes = json.nodes;
  const skin = json.skins[0]!;
  const jointNodes = new Set<number>(skin.joints);
  const nodeBySanitised = new Map<string, number>();
  nodes.forEach((node, i) => {
    if (!jointNodes.has(i)) return;
    const name = sanitise(String(node["name"] ?? ""));
    const prev = nodeBySanitised.get(name);
    if (prev !== undefined) throw new Error(`appendAnimationsToGlbBytes: joint name "${name}" is ambiguous (nodes ${prev} and ${i}) — refusing to guess`);
    nodeBySanitised.set(name, i);
  });
  const existingNames = new Set((json.animations ?? []).map((a) => a.name));
  for (const name of remove) {
    if (!existingNames.has(name)) throw new Error(`graftAnimationsToGlbBytes: clip "${name}" named for removal is not present — refusing to invent its slot`);
    if (replace.has(name)) throw new Error(`graftAnimationsToGlbBytes: clip "${name}" is named for both replacement and removal — refusing`);
  }
  for (const clip of clips) {
    if (replace.has(clip.clipName)) {
      if (!existingNames.has(clip.clipName)) throw new Error(`graftAnimationsToGlbBytes: clip "${clip.clipName}" named for replacement is not present — refusing to invent its slot`);
    } else if (existingNames.has(clip.clipName)) {
      throw new Error(`appendAnimationsToGlbBytes: clip "${clip.clipName}" already present — refusing a duplicate`);
    }
  }

  const appended: Uint8Array[] = [];
  let appendedLength = 0;
  const pushBytes = (bytes: Uint8Array): number => {
    const pad = align4(appendedLength) - appendedLength;
    if (pad > 0) { appended.push(new Uint8Array(pad)); appendedLength += pad; }
    const offset = declaredBinLength + appendedLength;
    appended.push(bytes);
    appendedLength += bytes.byteLength;
    return offset;
  };
  const bufferViews = json.bufferViews;
  const accessors = json.accessors;
  const animations: GlbAnimation[] = (json.animations ?? []).filter((a) => !remove.has(a.name));
  json.animations = animations;

  for (const clip of clips) {
    const channels: GlbAnimation["channels"] = [];
    const samplers: GlbAnimation["samplers"] = [];
    for (const track of clip.tracks) {
      const nodeIndex = nodeBySanitised.get(sanitise(track.boneName));
      if (nodeIndex === undefined) throw new Error(`appendAnimationsToGlbBytes: track bone "${track.boneName}" is not a joint of this rig`);
      const timesBytes = new Uint8Array(new Float32Array(track.times).buffer);
      const timesOffset = pushBytes(timesBytes);
      bufferViews.push({ buffer: 0, byteOffset: timesOffset, byteLength: timesBytes.byteLength });
      const timesAccessor = accessors.length;
      const tmin = Math.min(...track.times); const tmax = Math.max(...track.times);
      accessors.push({ bufferView: bufferViews.length - 1, componentType: 5126, count: track.times.length, type: "SCALAR", min: [tmin], max: [tmax] });
      const flat: number[] = [];
      const mins = [Infinity, Infinity, Infinity, Infinity];
      const maxs = [-Infinity, -Infinity, -Infinity, -Infinity];
      for (const v of track.values) {
        for (let c = 0; c < 4; c += 1) {
          const val = v[c] ?? 0;
          flat.push(val);
          if (val < mins[c]!) mins[c] = val;
          if (val > maxs[c]!) maxs[c] = val;
        }
      }
      const valuesBytes = new Uint8Array(new Float32Array(flat).buffer);
      const valuesOffset = pushBytes(valuesBytes);
      bufferViews.push({ buffer: 0, byteOffset: valuesOffset, byteLength: valuesBytes.byteLength });
      const valuesAccessor = accessors.length;
      accessors.push({ bufferView: bufferViews.length - 1, componentType: 5126, count: track.values.length, type: "VEC4", min: mins, max: maxs });
      const samplerIndex = samplers.length;
      samplers.push({ input: timesAccessor, interpolation: "LINEAR", output: valuesAccessor });
      channels.push({ sampler: samplerIndex, target: { node: nodeIndex, path: "rotation" } });
    }
    if (replace.has(clip.clipName)) {
      const at = animations.findIndex((a) => a.name === clip.clipName);
      if (at < 0) throw new Error(`graftAnimationsToGlbBytes: clip "${clip.clipName}" named for replacement vanished — refusing to guess`);
      animations[at] = { name: clip.clipName, channels, samplers };
    } else {
      animations.push({ name: clip.clipName, channels, samplers });
    }
  }

  json.buffers[0]!.byteLength = declaredBinLength + appendedLength;
  const jsonText = JSON.stringify(json);
  const jsonBytes = new TextEncoder().encode(jsonText);
  const jsonPadded = align4(jsonBytes.length);
  const binOut = new Uint8Array(baseBin.length + appendedLength);
  binOut.set(baseBin, 0);
  let pos = baseBin.length;
  for (const chunk of appended) { binOut.set(chunk, pos); pos += chunk.byteLength; }
  const binPadded = align4(binOut.length);
  const total = 12 + 8 + jsonPadded + 8 + binPadded;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonPadded, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonPadded);
  const binHeader = 20 + jsonPadded;
  view.setUint32(binHeader, binPadded, true);
  view.setUint32(binHeader + 4, 0x004e4942, true);
  out.set(binOut, binHeader + 8);
  return out;
}

/** Append-only graft: refuses clip names the file already carries. */
export function appendAnimationsToGlbBytes(inputBytes: Uint8Array, clips: readonly GuardClipToAppend[]): Uint8Array {
  return graftAnimationsToGlbBytes(inputBytes, clips, new Set());
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Proof that only animations/appended accessors grew: every pre-existing section is intact.
 * Animations named in `replacedClipNames` may differ at their own index (same name, same
 * slot); every other pre-existing animation must be byte-identical in order.
 */
export function preservationProof(
  inputBytes: Uint8Array,
  outputBytes: Uint8Array,
  replacedClipNames: ReadonlySet<string> = new Set(),
  removedClipNames: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
  const before = parseGlb(inputBytes);
  const after = parseGlb(outputBytes);
  const declaredBefore = before.json.buffers[0]!.byteLength;
  const binPrefixIdentical = Buffer.compare(Buffer.from(before.bin.subarray(0, declaredBefore)), Buffer.from(after.bin.subarray(0, declaredBefore))) === 0;
  const beforeAnimations = (before.json.animations ?? []).filter((a) => !removedClipNames.has(a.name));
  const afterAnimations = after.json.animations ?? [];
  const animationsIntact =
    afterAnimations.length >= beforeAnimations.length &&
    beforeAnimations.every((anim, i) => {
      const other = afterAnimations[i]!;
      if (other.name !== anim.name) return false;
      return replacedClipNames.has(anim.name) ? true : deepEqual(other, anim);
    });
  const section = (name: string): boolean => deepEqual(before.json[name] ?? null, after.json[name] ?? null);
  const prefixOf = (name: string): boolean => {
    const b = (before.json[name] ?? []) as unknown[];
    const a = (after.json[name] ?? []) as unknown[];
    return a.length >= b.length && deepEqual(a.slice(0, b.length), b);
  };
  return {
    binPrefixBytesIdentical: binPrefixIdentical,
    binPrefixBytes: declaredBefore,
    meshesIdentical: section("meshes"),
    materialsIdentical: section("materials"),
    skinsIdentical: section("skins"),
    nodesIdentical: section("nodes"),
    scenesIdentical: section("scenes"),
    imagesIdentical: section("images"),
    texturesIdentical: section("textures"),
    extensionsUsedIdentical: section("extensionsUsed"),
    existingAnimationsIdentical: animationsIntact,
    nonReplacedAnimationsIdentical: animationsIntact,
    replacedAnimations: [...replacedClipNames],
    removedAnimations: [...removedClipNames],
    accessorsPrefixIdentical: prefixOf("accessors"),
    bufferViewsPrefixIdentical: prefixOf("bufferViews"),
    animationsBefore: (before.json.animations ?? []).map((a) => a.name),
    animationsAfter: (after.json.animations ?? []).map((a) => a.name),
  };
}
