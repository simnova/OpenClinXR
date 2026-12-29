import { describe, expect, it, vi } from "vitest";
import { BufferGeometry, Group, Mesh, MeshStandardMaterial, PerspectiveCamera } from "three";
import type { HumanoidLodCatalog } from "@openclinxr/station-humanoid-lod";
import { createHumanoidBodyLodRuntime, readBodyLodQueryConfig } from "@xr-asset-loading-lib/body-lod";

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

function actor() {
  const root = new Group();
  root.userData["openClinXrAssetPath"] = "/generated-humanoids/actor.glb";
  const body = new Mesh(new BufferGeometry(), new MeshStandardMaterial());
  body.name = "Body";
  root.add(body);
  return root;
}

function tierRoot(tag: string) {
  const root = new Group();
  const geometry = new BufferGeometry();
  geometry.userData["tag"] = tag;
  const body = new Mesh(geometry, new MeshStandardMaterial());
  body.name = "Body";
  root.add(body);
  return root;
}

async function settle() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("humanoid body LOD runtime", () => {
  it("memoizes a missing catalog and never requests a tier", async () => {
    const loadCatalog = vi.fn(async () => null);
    const loadTierRoot = vi.fn(async () => tierRoot("never"));
    const runtime = createHumanoidBodyLodRuntime({ loadCatalog, loadTierRoot });
    const root = actor();
    const camera = new PerspectiveCamera();
    camera.position.z = 10;
    camera.updateMatrixWorld(true);
    runtime.update({ actors: [{ actorId: "a", root }], camera, presenting: false });
    await settle();
    runtime.update({ actors: [{ actorId: "a", root }], camera, presenting: false });
    await settle();
    expect(loadCatalog).toHaveBeenCalledTimes(1);
    expect(loadTierRoot).not.toHaveBeenCalled();
  });

  it("refines to the full body near the camera while presenting, as on desktop", async () => {
    const loadTierRoot = vi.fn((url: URL) => Promise.resolve(tierRoot(url.pathname)));
    const swapTier = vi.fn();
    const runtime = createHumanoidBodyLodRuntime({
      loadCatalog: vi.fn(async () => ({ catalog, url: new URL("https://example.test/lod/actor/manifest.json") })),
      loadTierRoot,
      swapTier,
    });
    const root = actor();
    const camera = new PerspectiveCamera();
    camera.position.z = 10;
    camera.updateMatrixWorld(true);
    for (let i = 0; i < 3; i++) {
      runtime.update({ actors: [{ actorId: "a", root }], camera, presenting: true });
      await settle();
    }
    expect(runtime.snapshot()["a"]?.tier).toBe(2);
    camera.position.z = 1;
    camera.updateMatrixWorld(true);
    for (let i = 0; i < 3; i++) {
      runtime.update({ actors: [{ actorId: "a", root }], camera, presenting: true });
      await settle();
    }
    expect(runtime.snapshot()["a"]?.tier).toBe(0);
  });

  it("loads each tier once, caches it, drops stale results, and honors a forced tier", async () => {
    let resolveRoom!: (root: Group) => void;
    const room = new Promise<Group>((resolve) => { resolveRoom = resolve; });
    const loadTierRoot = vi.fn((url: URL) => url.pathname.endsWith("room.glb")
      ? room
      : Promise.resolve(tierRoot(url.pathname)));
    const swapTier = vi.fn();
    const runtime = createHumanoidBodyLodRuntime({
      loadCatalog: vi.fn(async () => ({ catalog, url: new URL("https://example.test/lod/actor/manifest.json") })),
      loadTierRoot,
      swapTier,
    });
    const root = actor();
    const camera = new PerspectiveCamera();
    camera.position.z = 10;
    camera.updateMatrixWorld(true);

    runtime.update({ actors: [{ actorId: "a", root }], camera, presenting: false });
    await settle();
    runtime.update({ actors: [{ actorId: "a", root }], camera, presenting: false });
    await settle();
    runtime.update({ actors: [{ actorId: "a", root }], camera, presenting: false, forceTier: 1 });
    resolveRoom(tierRoot("room"));
    await settle();
    expect(swapTier).not.toHaveBeenCalled();

    runtime.update({ actors: [{ actorId: "a", root }], camera, presenting: false, forceTier: 1 });
    await settle();
    expect(swapTier).toHaveBeenCalledTimes(1);
    expect(runtime.snapshot()["a"]?.tier).toBe(1);
    runtime.update({ actors: [{ actorId: "a", root }], camera, presenting: false, forceTier: 1 });
    await settle();
    expect(loadTierRoot.mock.calls.filter(([url]) => (url as URL).pathname.endsWith("approach.glb"))).toHaveLength(1);
    expect(loadTierRoot.mock.calls.filter(([url]) => (url as URL).pathname.endsWith("room.glb"))).toHaveLength(1);
    runtime.update({ actors: [{ actorId: "a", root }], camera, presenting: false, forceTier: 0 });
    await settle();
    expect(loadTierRoot.mock.calls.at(-1)?.[0].href).toBe("https://example.test/generated-humanoids/actor.glb");
    expect(loadTierRoot.mock.calls.some(([url]) => (url as URL).pathname.endsWith("full.glb"))).toBe(false);
    expect(readBodyLodQueryConfig("?openclinxrBodyLod=0&openclinxrBodyLodForceTier=2", ""))
      .toEqual({ enabled: false, forceTier: 2, assets: "high" });
  });

  it("stops requesting after a catalog or tier load fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const camera = new PerspectiveCamera();
    camera.position.z = 10;
    camera.updateMatrixWorld(true);

    const badCatalog = vi.fn(async () => { throw new SyntaxError("Unexpected token <"); });
    const noCatalog = createHumanoidBodyLodRuntime({ loadCatalog: badCatalog, loadTierRoot: vi.fn() });
    const rootA = actor();
    for (let frame = 0; frame < 3; frame += 1) {
      noCatalog.update({ actors: [{ actorId: "a", root: rootA }], camera, presenting: false });
      await settle();
    }
    expect(badCatalog).toHaveBeenCalledTimes(1);

    const badTier = vi.fn(async () => { throw new Error("HTTP 500"); });
    const swapTier = vi.fn();
    const noTier = createHumanoidBodyLodRuntime({
      loadCatalog: vi.fn(async () => ({ catalog, url: new URL("https://example.test/lod/actor/manifest.json") })),
      loadTierRoot: badTier,
      swapTier,
    });
    const rootB = actor();
    for (let frame = 0; frame < 4; frame += 1) {
      noTier.update({ actors: [{ actorId: "b", root: rootB }], camera, presenting: false });
      await settle();
    }
    expect(badTier).toHaveBeenCalledTimes(1);
    expect(swapTier).not.toHaveBeenCalled();
    expect(noTier.snapshot()["b"]?.tier).toBe(0);
    warn.mockRestore();
  });

  // F4: a built-bundle actor carries its catalog URL on the root; the runtime
  // must load tiers from the bundle slots, never the shipped lod index.
  it("F4: resolves the bundle catalog override stamped on the root and swaps to its tiers", async () => {
    const catalogUrl = "https://api.example.test/scenarios/f4_case_v1/built-bundle/lod/a0/manifest.json";
    const loadCatalog = vi.fn(async () => ({ catalog, url: new URL(catalogUrl) }));
    const loadTierRoot = vi.fn((url: URL) => Promise.resolve(tierRoot(url.pathname)));
    const swapTier = vi.fn();
    const runtime = createHumanoidBodyLodRuntime({ loadCatalog, loadTierRoot, swapTier });
    const root = actor();
    root.userData["openClinXrAssetPath"] = "https://api.example.test/scenarios/f4_case_v1/built-bundle/files/a0glb";
    root.userData["openClinXrBodyLodCatalogUrl"] = catalogUrl;
    const camera = new PerspectiveCamera();
    camera.position.z = 10;
    camera.updateMatrixWorld(true);
    for (let i = 0; i < 3; i += 1) {
      runtime.update({ actors: [{ actorId: "patient_f4_v1", root }], camera, presenting: false });
      await settle();
    }
    expect(loadCatalog).toHaveBeenCalledWith(catalogUrl);
    expect(runtime.snapshot()["patient_f4_v1"]?.tier).toBe(2);
    expect(loadTierRoot.mock.calls.some(([url]) => (url as URL).href.includes("/built-bundle/lod/a0/tiers/room.glb"))).toBe(true);
  });
});
