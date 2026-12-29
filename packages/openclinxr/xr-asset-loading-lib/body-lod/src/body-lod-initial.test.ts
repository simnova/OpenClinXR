import { describe, expect, it, vi } from "vitest";
import { Group, Mesh, MeshStandardMaterial, PerspectiveCamera, SphereGeometry } from "three";
import type { HumanoidLodCatalog } from "@openclinxr/station-humanoid-lod";
import {
  createHumanoidBodyLodRuntime,
  resolveBodyLodInitialLoad,
  spawnDistanceToSlotHeadM,
  tryResolveBodyLodInitialLoadSync,
} from "@xr-asset-loading-lib/body-lod";

const catalog: HumanoidLodCatalog = {
  schemaVersion: 1,
  source: { file: "actor.glb", bytes: 1, sha256: "a".repeat(64) },
  anatomyProfile: null,
  tiers: {
    room: { url: "tiers/room.glb", bytes: 1, sha256: "b".repeat(64), triangles: 1, mode: "test" },
    approach: { url: "tiers/approach.glb", bytes: 1, sha256: "c".repeat(64), triangles: 1, mode: "test" },
    full: { url: "tiers/full.glb", bytes: 1, sha256: "a".repeat(64), triangles: 1, mode: "test" },
  },
  regions: {}, unavailableRegions: [], roomSatisfiedRegions: [],
  initialTier: "room", inspectionFallbackTier: "full",
};

const FULL = "/generated-humanoids/actor.glb";
const MANIFEST = "https://example.test/generated-humanoids/lod/actor/manifest.json";
const record = { catalog, url: new URL(MANIFEST) };
const stubCatalog = () => vi.fn(async (_url: string) => record);

function actor(initialTier?: unknown) {
  const root = new Group();
  root.userData["openClinXrAssetPath"] = FULL;
  if (initialTier !== undefined) root.userData["openClinXrBodyLodInitialTier"] = initialTier;
  const body = new Mesh(new SphereGeometry(0.5), new MeshStandardMaterial());
  body.name = "Body";
  root.add(body);
  return root;
}

function tierRoot(tag: string) {
  const root = new Group();
  const body = new Mesh(new SphereGeometry(0.5), new MeshStandardMaterial());
  body.name = "Body";
  body.geometry.userData["tag"] = tag;
  root.add(body);
  return root;
}

async function settle() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("body LOD initial load", () => {
  it("stems only shipped actor GLBs", async () => {
    // Stem reached through the published initial-load resolver: a catalog
    // stem loads its per-stem manifest; a non-actor path falls back to full.
    const loadCatalog = stubCatalog();
    await resolveBodyLodInitialLoad(
      { assetPath: "/generated-humanoids/mpfb-gown-ed-robert-hayes.glb", distanceM: 20, search: "" },
      { loadCatalog },
    );
    expect(loadCatalog.mock.calls[0]?.[0]).toBe(
      "/generated-humanoids/lod/mpfb-gown-ed-robert-hayes/manifest.json",
    );
    const actorCatalog = stubCatalog();
    await resolveBodyLodInitialLoad(
      { assetPath: "/generated-humanoids/actor.glb?cache=1", distanceM: 20, search: "" },
      { loadCatalog: actorCatalog },
    );
    expect(actorCatalog.mock.calls[0]?.[0]).toBe("/generated-humanoids/lod/actor/manifest.json");
    await expect(resolveBodyLodInitialLoad(
      { assetPath: "/meshes/prop.glb", distanceM: 20, search: "" }, { loadCatalog: stubCatalog() },
    )).resolves.toEqual({ url: "/meshes/prop.glb", tier: 0 });
  });

  it("measures spawn distance to slot head height and nulls without a camera", () => {
    const slot = new Group();
    slot.position.set(0, 1, 0);
    slot.updateMatrixWorld(true);
    const camera = new PerspectiveCamera();
    camera.position.set(0, 1.5, 5);
    camera.updateMatrixWorld(true);
    // head (0, 2.6, 0) vs camera (0, 1.5, 5): sqrt(1.21 + 25).
    expect(spawnDistanceToSlotHeadM(slot, camera)).toBeCloseTo(Math.sqrt(26.21), 5);
    expect(spawnDistanceToSlotHeadM(slot, null)).toBeNull();
  });

  it("picks the tier URL from spawn distance", async () => {
    const loadCatalog = stubCatalog();
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 1, search: "" }, { loadCatalog },
    )).resolves.toEqual({ url: FULL, tier: 0 });
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 5.6, search: "" }, { loadCatalog },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/approach.glb",
      tier: 1,
    });
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "" }, { loadCatalog },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/room.glb",
      tier: 2,
    });
  });

  it("loads the full GLB when disabled and honors a forced tier", async () => {
    const loadCatalog = stubCatalog();
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "?openclinxrBodyLod=0" }, { loadCatalog },
    )).resolves.toEqual({ url: FULL, tier: 0 });
    expect(loadCatalog).not.toHaveBeenCalled();
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 1, search: "?openclinxrBodyLodForceTier=2" }, { loadCatalog },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/room.glb",
      tier: 2,
    });
  });

  it("caps a supine actor's first GLB at the approach tier, forced or by distance", async () => {
    // The room tier is re-meshed; a supine contact solve on it put Aisha's head 34 degrees off full.
    const loadCatalog = stubCatalog();
    const approach = { url: "https://example.test/generated-humanoids/lod/actor/tiers/approach.glb", tier: 1 };
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "", maxInitialTier: 1 }, { loadCatalog },
    )).resolves.toEqual(approach);
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 1, search: "?openclinxrBodyLodForceTier=2", maxInitialTier: 1 }, { loadCatalog },
    )).resolves.toEqual(approach);
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 1, search: "", maxInitialTier: 1 }, { loadCatalog },
    )).resolves.toEqual({ url: FULL, tier: 0 });
  });

  it("falls back to the full GLB without a camera, off-catalog, or on catalog failure", async () => {
    const loadCatalog = stubCatalog();
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: null, search: "" }, { loadCatalog },
    )).resolves.toEqual({ url: FULL, tier: 0 });
    expect(loadCatalog).not.toHaveBeenCalled();
    await expect(resolveBodyLodInitialLoad(
      { assetPath: "/meshes/prop.glb", distanceM: 20, search: "" }, { loadCatalog },
    )).resolves.toEqual({ url: "/meshes/prop.glb", tier: 0 });
    const failing = vi.fn(async () => { throw new Error("HTTP 500"); });
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "" }, { loadCatalog: failing },
    )).resolves.toEqual({ url: FULL, tier: 0 });
    const missing = vi.fn(async () => null);
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "" }, { loadCatalog: missing },
    )).resolves.toEqual({ url: FULL, tier: 0 });
  });

  it("decides provably-full cases synchronously and defers only a possible tier", () => {
    expect(tryResolveBodyLodInitialLoadSync(
      { assetPath: FULL, distanceM: null, search: "" },
    )).toEqual({ url: FULL, tier: 0 });
    expect(tryResolveBodyLodInitialLoadSync(
      { assetPath: FULL, distanceM: 1, search: "?openclinxrBodyLod=0" },
    )).toEqual({ url: FULL, tier: 0 });
    expect(tryResolveBodyLodInitialLoadSync(
      { assetPath: FULL, distanceM: 20, search: "" },
    )).toBeNull();
  });

  it("starts runtime state at the loaded initial tier instead of refetching full", async () => {
    const loadTierRoot = vi.fn(async (url: URL) => tierRoot(url.pathname));
    const swapTier = vi.fn();
    const runtime = createHumanoidBodyLodRuntime({
      loadCatalog: stubCatalog(),
      loadTierRoot,
      swapTier,
    });
    const root = actor(2);
    const camera = new PerspectiveCamera();
    camera.position.z = 10;
    camera.updateMatrixWorld(true);
    runtime.update({ actors: [{ actorId: "a", root }], camera, presenting: false });
    expect(runtime.snapshot()["a"]?.tier).toBe(2);
    await settle();
    runtime.update({ actors: [{ actorId: "a", root }], camera, presenting: false });
    await settle();
    expect(swapTier).not.toHaveBeenCalled();
    expect(loadTierRoot.mock.calls.some(([url]) => (url as URL).pathname.endsWith("full.glb"))).toBe(false);
  });

  it("swaps up from the initial tier when the learner nears", async () => {
    const loadTierRoot = vi.fn(async (url: URL) => tierRoot(url.pathname));
    const swapTier = vi.fn();
    const runtime = createHumanoidBodyLodRuntime({
      loadCatalog: stubCatalog(),
      loadTierRoot,
      swapTier,
    });
    const root = actor(2);
    const camera = new PerspectiveCamera();
    camera.position.z = 1;
    camera.updateMatrixWorld(true);
    runtime.update({ actors: [{ actorId: "a", root }], camera, presenting: false });
    expect(runtime.snapshot()["a"]?.tier).toBe(2);
    await settle();
    runtime.update({ actors: [{ actorId: "a", root }], camera, presenting: false });
    await settle();
    expect(swapTier).toHaveBeenCalledTimes(1);
    expect(loadTierRoot.mock.calls.at(-1)?.[0].href).toBe("https://example.test/generated-humanoids/actor.glb");
    expect(runtime.snapshot()["a"]?.tier).toBe(0);
  });

  it("starts at tier 0 for a missing or invalid initial-tier stamp", async () => {
    for (const stamp of [undefined, 9, "room"]) {
      const runtime = createHumanoidBodyLodRuntime({
        loadCatalog: stubCatalog(),
        loadTierRoot: vi.fn(async (url: URL) => tierRoot(url.pathname)),
        swapTier: vi.fn(),
      });
      const root = actor(stamp);
      const camera = new PerspectiveCamera();
      camera.position.z = 10;
      camera.updateMatrixWorld(true);
      runtime.update({ actors: [{ actorId: "a", root }], camera, presenting: false });
      expect(runtime.snapshot()["a"]?.tier).toBe(0);
    }
  });
});
