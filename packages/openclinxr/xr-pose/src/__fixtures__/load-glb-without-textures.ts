/**
 * Test-only GLB loader shared by the xr-pose shipped-body tests.
 *
 * The tests strip texture references (skinning and contact never read them)
 * and used to hand the result to GLTFLoader as JSON with the BIN chunk
 * re-encoded as a base64 data: URI. For the 36-96 MB shipped humanoids that
 * round trip (base64 encode, an ~80-130 MB JSON string, base64 decode inside
 * the loader) cost ~1.5 s per load of the 61 MB child on an M1 Max, against
 * ~40 ms to parse the same bytes as a GLB container. Under the CPU
 * contention of full-mode spine-unit on a 4-vCPU CI runner that overhead
 * helped push heavy tests past their timeouts.
 *
 * This loader keeps the exact same JSON edits and rebuilds a GLB container
 * (JSON chunk + original BIN chunk) so GLTFLoader reads the binary directly.
 */
import type { Group } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

type GltfJson = {
  buffers?: Array<{ uri?: string; byteLength: number }>;
  materials?: Array<Record<string, unknown> & { pbrMetallicRoughness?: Record<string, unknown> }>;
  images?: unknown[];
  textures?: unknown[];
};

function pad4(n: number): number {
  return (n + 3) & ~3;
}

/** Same scene the base64 data-URI path produced, parsed from a GLB container instead. */
export async function loadGlbWithoutTextures(bytes: Uint8Array): Promise<Group> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== GLB_MAGIC) throw new Error("loadGlbWithoutTextures: not a GLB container");
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(Buffer.from(bytes.subarray(20, 20 + jsonLength)).toString()) as GltfJson;
  const binHeader = 20 + jsonLength;
  const binLength = binHeader + 8 <= bytes.byteLength ? view.getUint32(binHeader, true) : 0;
  const bin = bytes.subarray(binHeader + 8, binHeader + 8 + binLength);
  for (const buffer of json.buffers ?? []) delete buffer.uri;
  for (const material of json.materials ?? []) {
    delete material["normalTexture"];
    delete material["occlusionTexture"];
    delete material["emissiveTexture"];
    if (material.pbrMetallicRoughness) {
      delete material.pbrMetallicRoughness["baseColorTexture"];
      delete material.pbrMetallicRoughness["metallicRoughnessTexture"];
    }
  }
  json.images = [];
  json.textures = [];

  const jsonBytes = Buffer.from(JSON.stringify(json));
  const jsonPadded = pad4(jsonBytes.length);
  const binPadded = pad4(bin.byteLength);
  const out = Buffer.alloc(12 + 8 + jsonPadded + (bin.byteLength > 0 ? 8 + binPadded : 0));
  out.writeUInt32LE(GLB_MAGIC, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(jsonPadded, 12);
  out.writeUInt32LE(CHUNK_JSON, 16);
  out.fill(0x20, 20, 20 + jsonPadded);
  jsonBytes.copy(out, 20);
  if (bin.byteLength > 0) {
    const binOffset = 20 + jsonPadded;
    out.writeUInt32LE(binPadded, binOffset);
    out.writeUInt32LE(CHUNK_BIN, binOffset + 4);
    out.set(bin, binOffset + 8);
  }

  const platform = globalThis as unknown as { ProgressEvent?: typeof Event };
  if (!platform.ProgressEvent) platform.ProgressEvent = class extends Event {};
  const arrayBuffer = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
  return (await new GLTFLoader().parseAsync(arrayBuffer, "")).scene as Group;
}
