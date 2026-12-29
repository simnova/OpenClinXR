import { describe, expect, it, vi } from "vitest";
import { BufferGeometry, Group, Mesh, MeshStandardMaterial, PerspectiveCamera } from "three";
import type { HumanoidLodCatalog } from "@openclinxr/station-humanoid-lod";
import {
  createHumanoidBodyLodRuntime,
  readBodyLodQueryConfig,
  resolveBodyLodInitialLoad,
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
const SHIPPED_MANIFEST = "https://example.test/generated-humanoids/lod/actor/manifest.json";
const record = { catalog, url: new URL(SHIPPED_MANIFEST) };
const DESKTOP_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0 Safari/537.36";
const OCULUS_UA = "Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 OculusBrowser/36.0 Chrome/130.0 VR Safari/537.36";

function actor() {
  const root = new Group();
  root.userData["openClinXrAssetPath"] = FULL;
  const body = new Mesh(new BufferGeometry(), new MeshStandardMaterial());
  body.name = "Body";
  root.add(body);
  return root;
}

function tierRoot(tag: string) {
  const root = new Group();
  const body = new Mesh(new BufferGeometry(), new MeshStandardMaterial());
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

async function drive(
  runtime: ReturnType<typeof createHumanoidBodyLodRuntime>,
  root: Group,
  input: { forceTier?: 0 | 1 | 2; assets?: "quest" | "high" },
  actorId = "a",
) {
  const camera = new PerspectiveCamera();
  camera.position.z = 10;
  camera.updateMatrixWorld(true);
  for (let i = 0; i < 5; i++) {
    runtime.update({ actors: [{ actorId, root }], camera, presenting: false, ...input });
    await settle();
  }
}

describe("body LOD asset variant selection", () => {
  it("defaults to high, uses OculusBrowser for Quest, and honors the query override", () => {
    expect(readBodyLodQueryConfig("", DESKTOP_UA).assets).toBe("high");
    expect(readBodyLodQueryConfig("", OCULUS_UA).assets).toBe("quest");
    expect(readBodyLodQueryConfig("?openclinxrBodyLodAssets=quest", DESKTOP_UA).assets).toBe("quest");
    expect(readBodyLodQueryConfig("?openclinxrBodyLodAssets=high", OCULUS_UA).assets).toBe("high");
    expect(readBodyLodQueryConfig("?openclinxrBodyLodAssets=quest", DESKTOP_UA).assets).toBe("quest");
    expect(readBodyLodQueryConfig("", OCULUS_UA).assets).toBe("quest");
    expect(readBodyLodQueryConfig("", DESKTOP_UA).assets).toBe("high");
  });

  it("rewrites only shipped room/approach tier URLs for Quest", async () => {
    // Reached through the published initial-load resolver (quest sibling
    // probed via tierExists), with the same shipped/bundle/full cases.
    const tierExists = vi.fn(async () => true);
    const loadCatalog = vi.fn(async () => record);
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "", userAgent: OCULUS_UA }, { loadCatalog, tierExists },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/room.quest.glb",
      tier: 2,
    });
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 5.6, search: "", userAgent: OCULUS_UA }, { loadCatalog, tierExists },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/approach.quest.glb",
      tier: 1,
    });
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "", userAgent: DESKTOP_UA }, { loadCatalog, tierExists },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/room.glb",
      tier: 2,
    });
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 1, search: "?openclinxrBodyLodAssets=quest", userAgent: OCULUS_UA },
      { loadCatalog, tierExists },
    )).resolves.toEqual({ url: FULL, tier: 0 });
    const bundleCatalog = vi.fn(async () => ({
      catalog,
      url: new URL("https://api.example.test/scenarios/case/built-bundle/lod/a0/manifest.json"),
    }));
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "", userAgent: OCULUS_UA },
      { loadCatalog: bundleCatalog, tierExists },
    )).resolves.toEqual({
      url: "https://api.example.test/scenarios/case/built-bundle/lod/a0/tiers/room.glb",
      tier: 2,
    });
  });
});

describe("body LOD initial load asset variant", () => {
  it("loads the original shipped tier on desktop/OpenCloudXR (no Quest probe)", async () => {
    const loadCatalog = vi.fn(async () => record);
    const tierExists = vi.fn(async () => true);
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "", userAgent: DESKTOP_UA }, { loadCatalog, tierExists },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/room.glb",
      tier: 2,
    });
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 5.6, search: "", userAgent: DESKTOP_UA }, { loadCatalog, tierExists },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/approach.glb",
      tier: 1,
    });
    expect(tierExists).not.toHaveBeenCalled();
  });

  it("loads Quest siblings for room and approach under OculusBrowser", async () => {
    const loadCatalog = vi.fn(async () => record);
    const tierExists = vi.fn(async () => true);
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "", userAgent: OCULUS_UA }, { loadCatalog, tierExists },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/room.quest.glb",
      tier: 2,
    });
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 5.6, search: "", userAgent: OCULUS_UA }, { loadCatalog, tierExists },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/approach.quest.glb",
      tier: 1,
    });
    expect(tierExists).toHaveBeenCalledTimes(2);
  });

  it("honors the query override over the user agent at initial load", async () => {
    const loadCatalog = vi.fn(async () => record);
    const tierExists = vi.fn(async () => true);
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "?openclinxrBodyLodAssets=high", userAgent: OCULUS_UA }, { loadCatalog, tierExists },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/room.glb",
      tier: 2,
    });
    expect(tierExists).not.toHaveBeenCalled();
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "?openclinxrBodyLodAssets=quest", userAgent: DESKTOP_UA }, { loadCatalog, tierExists },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/room.quest.glb",
      tier: 2,
    });
  });

  it("falls back to the high-quality tier when the Quest sibling is missing, and leaves full unchanged", async () => {
    const loadCatalog = vi.fn(async () => record);
    const tierExists = vi.fn(async () => false);
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "", userAgent: OCULUS_UA }, { loadCatalog, tierExists },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/room.glb",
      tier: 2,
    });
    const nearCatalog = vi.fn(async () => record);
    await expect(resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 1, search: "?openclinxrBodyLodAssets=quest", userAgent: OCULUS_UA },
      { loadCatalog: nearCatalog, tierExists },
    )).resolves.toEqual({ url: FULL, tier: 0 });
    expect(nearCatalog).not.toHaveBeenCalled();
  });
});

describe("body LOD runtime asset variant", () => {
  it("swaps to Quest siblings under OculusBrowser and to original tiers on desktop", async () => {
    const questLoads: string[] = [];
    const questRuntime = createHumanoidBodyLodRuntime({
      loadCatalog: vi.fn(async () => record),
      loadTierRoot: vi.fn(async (url: URL) => { questLoads.push(url.href); return tierRoot(url.pathname); }),
      swapTier: vi.fn(),
      userAgent: OCULUS_UA,
    });
    const questRoot = actor();
    await drive(questRuntime, questRoot, { forceTier: 2 });
    expect(questRuntime.snapshot()["a"]?.tier).toBe(2);
    await drive(questRuntime, questRoot, { forceTier: 1 });
    expect(questRuntime.snapshot()["a"]?.tier).toBe(1);
    expect(questLoads).toContain("https://example.test/generated-humanoids/lod/actor/tiers/room.quest.glb");
    expect(questLoads).toContain("https://example.test/generated-humanoids/lod/actor/tiers/approach.quest.glb");
    expect(questLoads.some((href) => href.endsWith("/tiers/room.glb"))).toBe(false);

    const desktopLoads: string[] = [];
    const desktopRuntime = createHumanoidBodyLodRuntime({
      loadCatalog: vi.fn(async () => record),
      loadTierRoot: vi.fn(async (url: URL) => { desktopLoads.push(url.href); return tierRoot(url.pathname); }),
      swapTier: vi.fn(),
      userAgent: DESKTOP_UA,
    });
    await drive(desktopRuntime, actor(), { forceTier: 2 });
    expect(desktopRuntime.snapshot()["a"]?.tier).toBe(2);
    expect(desktopLoads).toContain("https://example.test/generated-humanoids/lod/actor/tiers/room.glb");
    expect(desktopLoads.some((href) => href.includes(".quest.glb"))).toBe(false);
  });

  it("leaves the full tier and built-bundle tiers unchanged for Quest", async () => {
    const loads: string[] = [];
    const runtime = createHumanoidBodyLodRuntime({
      loadCatalog: vi.fn(async (url: string) => ({
        catalog,
        url: url.startsWith("http") ? new URL(url) : new URL(SHIPPED_MANIFEST),
      })),
      loadTierRoot: vi.fn(async (url: URL) => { loads.push(url.href); return tierRoot(url.pathname); }),
      swapTier: vi.fn(),
      userAgent: OCULUS_UA,
    });
    const root = actor();
    await drive(runtime, root, { forceTier: 2 });
    await drive(runtime, root, { forceTier: 0 });
    expect(loads.at(-1)).toBe("https://example.test/generated-humanoids/actor.glb");
    expect(loads.some((href) => href.endsWith("/tiers/full.glb"))).toBe(false);

    const bundleRoot = actor();
    bundleRoot.userData["openClinXrAssetPath"] = "https://api.example.test/scenarios/case/built-bundle/files/a0glb";
    bundleRoot.userData["openClinXrBodyLodCatalogUrl"] =
      "https://api.example.test/scenarios/case/built-bundle/lod/a0/manifest.json";
    const loadsBeforeBundle = loads.length;
    await drive(runtime, bundleRoot, { forceTier: 2 }, "bundle-actor");
    const bundleLoads = loads.slice(loadsBeforeBundle);
    expect(bundleLoads).toContain("https://api.example.test/scenarios/case/built-bundle/lod/a0/tiers/room.glb");
    expect(bundleLoads.some((href) => href.includes(".quest.glb"))).toBe(false);
  });

  it("falls back to the high-quality tier when the Quest sibling fails to load, without retrying it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const calls: string[] = [];
    const loadTierRoot = vi.fn(async (url: URL) => {
      calls.push(url.href);
      if (url.pathname.endsWith(".quest.glb")) throw new Error("HTTP 404");
      return tierRoot(url.pathname);
    });
    const swapTier = vi.fn();
    const runtime = createHumanoidBodyLodRuntime({
      loadCatalog: vi.fn(async () => record),
      loadTierRoot,
      swapTier,
      userAgent: OCULUS_UA,
    });
    const root = actor();
    await drive(runtime, root, { forceTier: 2 });
    expect(runtime.snapshot()["a"]?.tier).toBe(2);
    expect(swapTier).toHaveBeenCalled();
    expect(calls).toEqual([
      "https://example.test/generated-humanoids/lod/actor/tiers/room.quest.glb",
      "https://example.test/generated-humanoids/lod/actor/tiers/room.glb",
    ]);
    await drive(runtime, root, { forceTier: 0 });
    expect(runtime.snapshot()["a"]?.tier).toBe(0);
    const callsBeforeReturn = calls.length;
    await drive(runtime, root, { forceTier: 2 });
    expect(runtime.snapshot()["a"]?.tier).toBe(2);
    expect(calls.slice(callsBeforeReturn).some((href) => href.includes(".quest.glb"))).toBe(false);
    expect(calls.filter((href) => href.endsWith("/tiers/room.glb"))).toHaveLength(1);
    warn.mockRestore();
  });

  it("caches Quest and high-quality variants separately in one runtime", async () => {
    const calls: string[] = [];
    const runtime = createHumanoidBodyLodRuntime({
      loadCatalog: vi.fn(async () => record),
      loadTierRoot: vi.fn(async (url: URL) => { calls.push(url.href); return tierRoot(url.pathname); }),
      swapTier: vi.fn(),
    });
    const root = actor();
    await drive(runtime, root, { forceTier: 2, assets: "quest" });
    await drive(runtime, root, { forceTier: 0, assets: "quest" });
    await drive(runtime, root, { forceTier: 2, assets: "high" });
    await drive(runtime, root, { forceTier: 0, assets: "high" });
    await drive(runtime, root, { forceTier: 2, assets: "quest" });
    expect(runtime.snapshot()["a"]?.tier).toBe(2);
    expect(calls.filter((href) => href.endsWith("/tiers/room.quest.glb"))).toHaveLength(1);
    expect(calls.filter((href) => href.endsWith("/tiers/room.glb"))).toHaveLength(1);
  });
});
