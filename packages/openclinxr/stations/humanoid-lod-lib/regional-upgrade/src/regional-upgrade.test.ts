import { createHash } from "node:crypto";
import { Group, Mesh, MeshStandardMaterial, Texture } from "three";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { describe, expect, it, vi } from "vitest";
import {
  applyRegionalUpgrade,
  type RegionalPreparation,
} from "@station-humanoid-lod-lib/regional-upgrade";

const URL_ = "https://example.test/actors/an-actor/manifest.json";
const PAYLOAD = new Uint8Array([1, 2, 3, 4]);

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function bundleBytes(manifest: unknown, payload = PAYLOAD): ArrayBuffer {
  const json = new TextEncoder().encode(JSON.stringify(manifest));
  const buffer = new ArrayBuffer(8 + json.byteLength + payload.byteLength);
  const view = new Uint8Array(buffer);
  view.set(new TextEncoder().encode("W2F1"));
  new DataView(buffer).setUint32(4, json.byteLength, true);
  view.set(json, 8);
  view.set(payload, 8 + json.byteLength);
  return buffer;
}

function imageEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "img1",
    bytes: PAYLOAD.length,
    offset: 0,
    mimeType: "image/png",
    sha256: sha256Hex(PAYLOAD),
    width: 8,
    height: 8,
    ...overrides,
  };
}

function validManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    maps: [imageEntry()],
    bindings: [{
      material: "faceMat",
      maps: { map: "img1" },
      uvRect: [0, 0, 1, 1],
      blend: "all",
    }],
    ...overrides,
  };
}

function actorWithMaterial(material: MeshStandardMaterial): { gltf: GLTF; mesh: Mesh; scene: Group } {
  const mesh = new Mesh(undefined, material);
  const scene = new Group();
  scene.add(mesh);
  const gltf = {
    scene,
    parser: { associations: new Map(), json: { meshes: [] } },
  } as unknown as GLTF;
  return { gltf, mesh, scene };
}

function faceMaterial(): MeshStandardMaterial {
  const material = new MeshStandardMaterial();
  material.name = "faceMat";
  material.map = new Texture();
  return material;
}

function stubFetch(bytes: ArrayBuffer): void {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(bytes));
}

function stubBitmaps(width: number, height: number): { close: ReturnType<typeof vi.fn> } {
  const close = vi.fn();
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width, height, close })));
  return { close };
}

describe("regional upgrade", () => {
  it("keeps current actor materials and skips renderer preparation after a corrupt bundle", async () => {
    const original = new MeshStandardMaterial();
    const mesh = new Mesh(undefined, original);
    const scene = new Group();
    scene.add(mesh);
    const actor = { scene } as GLTF;
    const prepare = vi.fn<(ready: RegionalPreparation) => Promise<void>>(async ready => {
      ready.withMaterials(() => { throw new Error("Invalid bundles must never stage materials"); });
    });
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("invalid bundle"));
    try {
      await expect(applyRegionalUpgrade(actor, URL_, { prepare })).rejects.toThrow("Expected a W2F1 face upgrade");
      expect(prepare).not.toHaveBeenCalled();
      expect(mesh.material).toBe(original);
      expect(scene.children).toEqual([mesh]);
    } finally { fetch.mockRestore(); }
  });

  it("applies a valid tiled all-channel bundle, stages materials only inside preparation, and disposes back", async () => {
    const material = faceMaterial();
    const shared = material.map!;
    material.normalMap = shared;
    material.roughnessMap = new Texture();
    const { gltf, mesh } = actorWithMaterial(material);
    const tileLayout = {
      sourceSize: 4, gridSize: 2, coreSize: 2, padding: 1, stride: 4,
      atlasWidth: 8, atlasHeight: 8, tileIndices: [0, -1, 1, -1],
    };
    const bytes = bundleBytes(validManifest({
      maps: [imageEntry(), imageEntry({ id: "img2", offset: PAYLOAD.length })],
      bindings: [{
        material: "faceMat",
        maps: { map: "img1", normalMap: "img2", roughnessMap: "img2" },
        uvRect: [0, 0, 1, 1],
        blend: "all",
        tileLayout: "tiles",
      }],
      tileLayouts: { tiles: tileLayout },
    }), new Uint8Array([...PAYLOAD, ...PAYLOAD]));
    stubFetch(bytes);
    const { close } = stubBitmaps(8, 8);
    let captured: RegionalPreparation | undefined;
    const prepare = vi.fn<(ready: RegionalPreparation) => Promise<void>>(async ready => {
      captured = ready;
      expect(ready.textures.length).toBeGreaterThan(0);
      ready.withMaterials(() => {
        expect(mesh.material).not.toBe(material);
        expect(() => ready.withMaterials(() => undefined)).toThrow(
          "The actor's materials changed during regional preparation",
        );
      });
    });
    try {
      const result = await applyRegionalUpgrade(gltf, URL_, { prepare });
      expect(prepare).toHaveBeenCalledOnce();
      expect(mesh.material).not.toBe(material);
      expect(result.receipt.textures).toBe(2);
      expect(result.receipt.tileLookups).toBe(1);
      expect(result.receipt.bytes).toBe(bytes.byteLength);
      expect(result.receipt.materials).toEqual([{
        name: "faceMat", blend: "all", channels: ["map", "normalMap", "roughnessMap"], uvRect: [0, 0, 1, 1], tileLayout: "tiles",
      }]);
      const variant = mesh.material as MeshStandardMaterial;
      const shader = {
        uniforms: {} as Record<string, { value: unknown }>,
        vertexShader: "#include <common>\n#include <begin_vertex>",
        fragmentShader: "#include <common>\n#include <map_fragment>\n#include <normal_fragment_maps>\n#include <roughnessmap_fragment>",
      };
      variant.onBeforeCompile(shader as never, undefined as never);
      expect(shader.fragmentShader).toContain("faceMixMap");
      expect(shader.uniforms["uFaceLookup"]).toBeDefined();
      expect(() => captured!.withMaterials(() => undefined)).toThrow("Regional preparation has ended");
      await expect(applyRegionalUpgrade(gltf, URL_)).rejects.toThrow("Face upgrade is already attached");
      result.dispose();
      expect(mesh.material).toBe(material);
      expect(close).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it("applies a rest-head bundle selected by parser mesh name and patches the vertex shader", async () => {
    const material = faceMaterial();
    const { gltf, mesh } = actorWithMaterial(material);
    (gltf.parser.associations as Map<unknown, unknown>).set(mesh, { meshes: 0 });
    (gltf.parser.json as { meshes: unknown[] }).meshes = [{ name: "parserFace" }];
    stubFetch(bundleBytes(validManifest({
      maps: [imageEntry({ width: 2, height: 2 })],
      bindings: [{
        material: "faceMat",
        maps: { map: "img1" },
        uvRect: [0, 0, 1, 1],
        blend: "rest-head",
        meshNames: ["parserFace"],
      }],
      headBlend: { minY: 0, maxY: 1, minAbsX: 0, maxAbsX: 1 },
    })));
    stubBitmaps(2, 2);
    try {
      const result = await applyRegionalUpgrade(gltf, URL_);
      const variant = mesh.material as MeshStandardMaterial;
      const shader = {
        uniforms: {} as Record<string, { value: unknown }>,
        vertexShader: "#include <common>\n#include <begin_vertex>",
        fragmentShader: "#include <common>\n#include <map_fragment>",
      };
      variant.onBeforeCompile(shader as never, undefined as never);
      expect(shader.vertexShader).toContain("vFaceRestPosition = position;");
      expect(shader.fragmentShader).toContain("#define FACE_REST_HEAD");
      result.dispose();
      expect(mesh.material).toBe(material);
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it("applies a rest-region bundle on an array-material mesh", async () => {
    const material = faceMaterial();
    const other = new MeshStandardMaterial();
    const { gltf, mesh } = actorWithMaterial(material);
    mesh.material = [material, other];
    stubFetch(bundleBytes(validManifest({
      maps: [imageEntry({ width: 2, height: 2 })],
      bindings: [{
        material: "faceMat",
        maps: { map: "img1" },
        uvRect: [0, 0, 1, 1],
        blend: "rest-region",
        restRegion: { min: [0, 0, 0], max: [1, 1, 1], feather: [0.1, 0.1, 0.1] },
      }],
    })));
    stubBitmaps(2, 2);
    try {
      const result = await applyRegionalUpgrade(gltf, URL_);
      const regional = mesh.material as unknown[];
      expect(regional[0]).not.toBe(material);
      expect(regional[1]).toBe(other);
      const variant = regional[0] as MeshStandardMaterial;
      const shader = {
        uniforms: {} as Record<string, { value: unknown }>,
        vertexShader: "#include <common>\n#include <begin_vertex>",
        fragmentShader: "#include <common>\n#include <map_fragment>",
      };
      variant.onBeforeCompile(shader as never, undefined as never);
      expect(shader.fragmentShader).toContain("#define LOD_REST_REGION");
      expect(shader.uniforms["uRegionMin"]).toBeDefined();
      result.dispose();
      expect(mesh.material).toEqual([material, other]);
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it("refuses malformed bundle manifests before any preparation", async () => {
    const truncated = new ArrayBuffer(8);
    new Uint8Array(truncated).set(new TextEncoder().encode("W2F1"));
    new DataView(truncated).setUint32(4, 999, true);
    const cases: ReadonlyArray<{ name: string; bytes: ArrayBuffer; message: string }> = [
      { name: "truncated", bytes: truncated, message: "Invalid face upgrade manifest length" },
      { name: "version", bytes: bundleBytes(validManifest({ version: 2 })), message: "Unsupported or empty face upgrade manifest" },
      { name: "image entry", bytes: bundleBytes(validManifest({ maps: [imageEntry({ width: 0 })] })), message: "Invalid regional upgrade image entry" },
      {
        name: "contiguous",
        bytes: bundleBytes(validManifest({
          maps: [imageEntry(), { ...imageEntry({ id: "img2" }), offset: 8 }],
        }), new Uint8Array(12)),
        message: "Face upgrade payload ranges must be contiguous",
      },
      {
        name: "unknown map",
        bytes: bundleBytes(validManifest({
          bindings: [{ material: "faceMat", maps: { map: "missing" }, uvRect: [0, 0, 1, 1], blend: "all" }],
        })),
        message: "Unknown face upgrade map reference",
      },
      {
        name: "unreferenced",
        bytes: bundleBytes(validManifest({
          maps: [imageEntry(), { ...imageEntry({ id: "img2" }), offset: PAYLOAD.length }],
        }), new Uint8Array(8)),
        message: "Face upgrade contains unreferenced PNGs",
      },
      {
        name: "duplicate material",
        bytes: bundleBytes(validManifest({
          bindings: [
            { material: "faceMat", maps: { map: "img1" }, uvRect: [0, 0, 1, 1], blend: "all" },
            { material: "faceMat", maps: { map: "img1" }, uvRect: [0, 0, 1, 1], blend: "all" },
          ],
        })),
        message: "Invalid face upgrade material binding",
      },
      {
        name: "missing tile layout",
        bytes: bundleBytes(validManifest({
          bindings: [{ material: "faceMat", maps: { map: "img1" }, uvRect: [0, 0, 1, 1], blend: "all", tileLayout: "nope" }],
        })),
        message: "Missing face tile layout",
      },
      {
        name: "bad tile layout",
        bytes: bundleBytes(validManifest({
          bindings: [{ material: "faceMat", maps: { map: "img1" }, uvRect: [0, 0, 1, 1], blend: "all", tileLayout: "tiles" }],
          tileLayouts: { tiles: { sourceSize: 4, gridSize: 2, coreSize: 2, padding: 1, stride: 99, atlasWidth: 8, atlasHeight: 8, tileIndices: [0, 0, 0, 0] } },
        })),
        message: "Invalid face tile layout",
      },
      {
        name: "rest bounds",
        bytes: bundleBytes(validManifest({
          bindings: [{
            material: "faceMat", maps: { map: "img1" }, uvRect: [0, 0, 1, 1], blend: "rest-region",
            restRegion: { min: [0, 0, 0], max: [1, 1, 1], feather: [0.6, 0.1, 0.1] },
          }],
        })),
        message: "Invalid regional upgrade rest bounds",
      },
      {
        name: "head bounds",
        bytes: bundleBytes(validManifest({
          bindings: [{ material: "faceMat", maps: { map: "img1" }, uvRect: [0, 0, 1, 1], blend: "rest-head" }],
          headBlend: { minY: 1, maxY: 0, minAbsX: 0, maxAbsX: 1 },
        })),
        message: "Invalid face upgrade rest-space bounds",
      },
    ];
    for (const testCase of cases) {
      const prepare = vi.fn(async () => undefined);
      const { gltf } = actorWithMaterial(faceMaterial());
      stubFetch(testCase.bytes);
      try {
        await expect(applyRegionalUpgrade(gltf, URL_, { prepare }), testCase.name)
          .rejects.toThrow(testCase.message);
        expect(prepare, testCase.name).not.toHaveBeenCalled();
      } finally {
        vi.restoreAllMocks();
      }
    }
  });

  it("refuses HTTP, hash, dimension, aborted and unmatched-material failures", async () => {
    const valid = bundleBytes(validManifest());
    // HTTP failure.
    {
      const { gltf } = actorWithMaterial(faceMaterial());
      vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("nope", { status: 404 }));
      try {
        await expect(applyRegionalUpgrade(gltf, URL_)).rejects.toThrow("Face upgrade HTTP 404");
      } finally { vi.restoreAllMocks(); }
    }
    // Catalog hash mismatch.
    {
      const { gltf } = actorWithMaterial(faceMaterial());
      stubFetch(valid);
      try {
        await expect(applyRegionalUpgrade(gltf, URL_, { expectedSha256: "0".repeat(64) }))
          .rejects.toThrow("Regional upgrade does not match the catalog hash");
      } finally { vi.restoreAllMocks(); }
    }
    // Aborted signal.
    {
      const { gltf } = actorWithMaterial(faceMaterial());
      stubFetch(valid);
      try {
        await expect(applyRegionalUpgrade(gltf, URL_, { signal: AbortSignal.abort() }))
          .rejects.toMatchObject({ name: "AbortError" });
      } finally { vi.restoreAllMocks(); }
    }
    // Material not in the scene.
    {
      const material = new MeshStandardMaterial();
      material.name = "otherMat";
      material.map = new Texture();
      const { gltf } = actorWithMaterial(material);
      stubFetch(valid);
      stubBitmaps(8, 8);
      try {
        await expect(applyRegionalUpgrade(gltf, URL_)).rejects.toThrow("Face upgrade material not found: faceMat");
      } finally { vi.unstubAllGlobals(); vi.restoreAllMocks(); }
    }
    // Material present but missing the bound channel.
    {
      const material = new MeshStandardMaterial();
      material.name = "faceMat";
      const { gltf } = actorWithMaterial(material);
      stubFetch(valid);
      stubBitmaps(8, 8);
      try {
        await expect(applyRegionalUpgrade(gltf, URL_)).rejects.toThrow("Face upgrade incompatible with active material faceMat");
      } finally { vi.unstubAllGlobals(); vi.restoreAllMocks(); }
    }
    // Bound mesh selector matches no mesh.
    {
      const { gltf } = actorWithMaterial(faceMaterial());
      stubFetch(bundleBytes(validManifest({
        bindings: [{ material: "faceMat", maps: { map: "img1" }, uvRect: [0, 0, 1, 1], blend: "all", meshNames: ["absentMesh"] }],
      })));
      stubBitmaps(8, 8);
      try {
        await expect(applyRegionalUpgrade(gltf, URL_)).rejects.toThrow("A regional material binding selected no meshes");
      } finally { vi.unstubAllGlobals(); vi.restoreAllMocks(); }
    }
    // Image bytes hash mismatch against the manifest entry.
    {
      const { gltf } = actorWithMaterial(faceMaterial());
      stubFetch(bundleBytes(validManifest({ maps: [imageEntry({ sha256: "0".repeat(64) })] })));
      stubBitmaps(8, 8);
      const prepare = vi.fn(async () => undefined);
      try {
        await expect(applyRegionalUpgrade(gltf, URL_, { prepare })).rejects.toThrow("Regional image hash mismatch: img1");
        expect(prepare).not.toHaveBeenCalled();
      } finally { vi.unstubAllGlobals(); vi.restoreAllMocks(); }
    }
    // Decoded dimensions mismatch.
    {
      const { gltf } = actorWithMaterial(faceMaterial());
      stubFetch(valid);
      stubBitmaps(99, 99);
      try {
        await expect(applyRegionalUpgrade(gltf, URL_)).rejects.toThrow("Regional image dimensions mismatch: img1");
      } finally { vi.unstubAllGlobals(); vi.restoreAllMocks(); }
    }
  });
});
