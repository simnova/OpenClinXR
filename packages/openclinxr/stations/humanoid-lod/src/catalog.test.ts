import { Group, Mesh, MeshStandardMaterial } from "three";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { describe, expect, it, vi } from "vitest";
import {
  type HumanoidLodCatalog,
  type HumanoidLodTier,
  loadHumanoidLodCatalog,
  resolveHumanoidLodSelection,
} from "@openclinxr/station-humanoid-lod";import {
  applyRegionalUpgrade,
  type RegionalPreparation,
} from "./upgrade.js";

const url = "https://example.test/actors/an-actor/manifest.json";
const sha256 = "b".repeat(64);
const catalog: HumanoidLodCatalog = {
  schemaVersion: 1,
  source: { file: "actor.glb", bytes: 100, sha256 },
  anatomyProfile: "example",
  tiers: {
    room: { url: "tiers/room.glb", bytes: 20, sha256, triangles: 100, mode: "texture-only" },
    approach: { url: "tiers/approach.glb", bytes: 40, sha256, triangles: 100, mode: "texture-only" },
    full: { url: "tiers/full.glb", bytes: 100, sha256, triangles: 100, mode: "source" },
  },
  regions: { face: { url: "regions/face.bin", bytes: 10, sha256, baseTier: "room" } },
  roomSatisfiedRegions: ["hand"],
  unavailableRegions: [{ name: "foot", fallbackTier: "full", reason: "regional-build-unavailable" }],
  initialTier: "room",
  inspectionFallbackTier: "full",
};

async function loadCatalog(value: unknown): Promise<HumanoidLodCatalog> {
  const response = new Response(JSON.stringify(value));
  Object.defineProperty(response, "url", { value: url });
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
  try {
    return (await loadHumanoidLodCatalog(url)).catalog;
  } finally { fetchSpy.mockRestore(); }
}

describe("humanoid LOD catalog", () => {
  it("resolves room entry and the requested regional file without eagerly selecting a full asset", async () => {
    const parsed = await loadCatalog(catalog);
    const initial = resolveHumanoidLodSelection(parsed, url);
    expect(initial.asset.url.href).toBe("https://example.test/actors/an-actor/tiers/room.glb");
    expect(initial.regional).toBeUndefined();
    const face = resolveHumanoidLodSelection(parsed, url, { region: "face" });
    expect(face.tier).toBe("room");
    expect(face.regional?.url.href).toBe("https://example.test/actors/an-actor/regions/face.bin");
  });

  it("distinguishes a room-satisfied region from an inspection that needs native detail", async () => {
    const parsed = await loadCatalog(catalog);
    expect(resolveHumanoidLodSelection(parsed, url, { region: "hand" })).toMatchObject({
      tier: "room", regional: undefined, usedInspectionFallback: false,
    });
    for (const region of ["foot", "unknown"]) {
      expect(resolveHumanoidLodSelection(parsed, url, { region })).toMatchObject({
        tier: "full", regional: undefined, usedInspectionFallback: true,
      });
    }
  });

  it("rejects an escaped region URL, a duplicate region and a full tier with a different digest", async () => {
    const eye = catalog.regions["face"]!;
    await expect(loadCatalog({
      ...catalog, regions: { face: { ...eye, url: "../face.bin" } },
    })).rejects.toThrow("Invalid humanoid LOD region");
    await expect(loadCatalog({ ...catalog, roomSatisfiedRegions: ["face"] })).rejects.toThrow("Invalid room-satisfied");
    await expect(loadCatalog({
      ...catalog, tiers: { ...catalog.tiers, full: { ...catalog.tiers.full, sha256: "a".repeat(64) } },
    })).rejects.toThrow("does not match");
  });
});

describe("humanoid LOD browser API", () => {
  it("fetches the catalog alone and resolves tier URLs relative to its response", async () => {
    const effectiveUrl = "https://example.test/final/manifest.json";
    const response = new Response(JSON.stringify(catalog));
    Object.defineProperty(response, "url", { value: effectiveUrl });
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
    try {
      const loading = await loadHumanoidLodCatalog(url);
      const tiers: HumanoidLodTier[] = ["room", "approach", "full"];
      for (const tier of tiers) {
        const target = resolveHumanoidLodSelection(loading.catalog, loading.url, { tier });
        expect(target.asset.url.href).toBe("https://example.test/final/tiers/" + tier + ".glb");
      }
      expect(fetch).toHaveBeenCalledExactlyOnceWith(url, { signal: null });
    } finally { fetch.mockRestore(); }
  });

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
      await expect(applyRegionalUpgrade(actor, url, { prepare })).rejects.toThrow("Expected a W2F1 face upgrade");
      expect(prepare).not.toHaveBeenCalled();
      expect(mesh.material).toBe(original);
      expect(scene.children).toEqual([mesh]);
    } finally { fetch.mockRestore(); }
  });
});
