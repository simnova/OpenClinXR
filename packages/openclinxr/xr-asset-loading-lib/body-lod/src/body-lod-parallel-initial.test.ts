import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HumanoidLodCatalog } from "@openclinxr/station-humanoid-lod";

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
const MANIFEST_URL = "https://example.test/generated-humanoids/lod/actor/manifest.json";
const REDIRECTED_MANIFEST_URL = "https://example.test/generated-humanoids/lod/redirected/manifest.json";
const DESKTOP_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0 Safari/537.36";
const OCULUS_UA = "Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 OculusBrowser/36.0 Chrome/130.0 VR Safari/537.36";

type RecordedFetch = { url: string; method: string };
type FetchHandler = (url: string, method: string) => Promise<Response> | Response;

function fakeResponse(init: { ok?: boolean; status?: number; json?: unknown; url?: string } = {}): Response {
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    url: init.url ?? "",
    json: async () => init.json,
  } as unknown as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function installFetch(handler: FetchHandler): RecordedFetch[] {
  const calls: RecordedFetch[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: unknown, init?: { method?: string }) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    return handler(url, method);
  }));
  return calls;
}

function immediateFetch(options: {
  stems?: string[];
  manifestBody?: unknown;
  manifestUrl?: string;
  headOk?: boolean | ((url: string) => boolean);
  headRejects?: boolean;
} = {}): FetchHandler {
  return (url, method) => {
    if (url.includes("/lod/index.json")) {
      return fakeResponse({ json: { stems: options.stems ?? ["actor"] }, url: "https://example.test/generated-humanoids/lod/index.json" });
    }
    if (method === "HEAD") {
      if (options.headRejects) return Promise.reject(new Error("network down"));
      const ok = typeof options.headOk === "function" ? options.headOk(url) : (options.headOk ?? true);
      return fakeResponse({ ok });
    }
    return fakeResponse({
      json: options.manifestBody ?? catalog,
      url: options.manifestUrl ?? MANIFEST_URL,
    });
  };
}

/** Fresh module per test so the page-lifetime catalog index cache starts empty. */
async function freshRuntimeModule() {
  vi.resetModules();
  return import("@xr-asset-loading-lib/body-lod");
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  vi.stubGlobal("window", { location: { search: "", href: "https://example.test/" } } as never);
  vi.stubGlobal("performance", { now: () => 100 } as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("body LOD initial load parallel default path (IS-80 R1)", () => {
  it("starts the index, the manifest and the predicted Quest HEAD before any of them resolves", async () => {
    const runtime = await freshRuntimeModule();
    const index = deferred<Response>();
    const manifest = deferred<Response>();
    const head = deferred<Response>();
    const calls = installFetch((url, method) => {
      if (url.includes("/lod/index.json")) return index.promise;
      if (method === "HEAD") return head.promise;
      return manifest.promise;
    });

    const pending = runtime.resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 5.6, search: "", userAgent: OCULUS_UA },
    );
    await flushMicrotasks();

    // All three requests are already in flight while every response is still deferred.
    expect(calls).toHaveLength(3);
    expect(calls).toContainEqual({ url: "/generated-humanoids/lod/index.json", method: "GET" });
    expect(calls).toContainEqual({ url: "/generated-humanoids/lod/actor/manifest.json", method: "GET" });
    expect(calls).toContainEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/approach.quest.glb",
      method: "HEAD",
    });

    // Manifest and HEAD settling first must not finish the decision: the index still gates it.
    manifest.resolve(fakeResponse({ json: catalog, url: MANIFEST_URL }));
    head.resolve(fakeResponse({ ok: true }));
    await flushMicrotasks();
    index.resolve(fakeResponse({ json: { stems: ["actor"] } }));

    await expect(pending).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/approach.quest.glb",
      tier: 1,
    });
    expect(calls.filter((call) => call.method === "HEAD")).toHaveLength(1);
  });

  it("loads the Quest sibling when the speculative HEAD finds it, and the high tier when it does not", async () => {
    const present = await freshRuntimeModule();
    const presentCalls = installFetch(immediateFetch({ headOk: true }));
    await expect(present.resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "", userAgent: OCULUS_UA },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/room.quest.glb",
      tier: 2,
    });
    expect(presentCalls.filter((call) => call.method === "HEAD").map((call) => call.url)).toEqual([
      "https://example.test/generated-humanoids/lod/actor/tiers/room.quest.glb",
    ]);

    const missing = await freshRuntimeModule();
    installFetch(immediateFetch({ headOk: false }));
    await expect(missing.resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 5.6, search: "", userAgent: OCULUS_UA },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/approach.glb",
      tier: 1,
    });
  });

  it("keeps the high tier when the speculative HEAD rejects, without an unhandled rejection", async () => {
    const runtime = await freshRuntimeModule();
    installFetch(immediateFetch({ headRejects: true }));
    await expect(runtime.resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "", userAgent: OCULUS_UA },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/room.glb",
      tier: 2,
    });
  });

  it("loads the full GLB when the stem is not in the index, discarding the speculative manifest", async () => {
    const runtime = await freshRuntimeModule();
    const calls = installFetch(immediateFetch({ stems: ["someone-else"], headOk: true }));
    await expect(runtime.resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "", userAgent: OCULUS_UA },
    )).resolves.toEqual({ url: FULL, tier: 0 });
    // Chosen IS-80 trade-off: the manifest fetch starts with the index, so a non-catalog
    // shipped-pattern stem costs one (here wasted) manifest request.
    expect(calls.filter((call) => call.url.endsWith("/manifest.json"))).toHaveLength(1);
  });

  it("loads the full GLB when the catalog is invalid", async () => {
    const runtime = await freshRuntimeModule();
    installFetch(immediateFetch({ manifestBody: { not: "a catalog" } }));
    await expect(runtime.resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "", userAgent: OCULUS_UA },
    )).resolves.toEqual({ url: FULL, tier: 0 });
  });

  it("issues no HEAD for the desktop/high variant", async () => {
    const runtime = await freshRuntimeModule();
    const calls = installFetch(immediateFetch({ headOk: true }));
    await expect(runtime.resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "", userAgent: DESKTOP_UA },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/room.glb",
      tier: 2,
    });
    expect(calls.some((call) => call.method === "HEAD")).toBe(false);
    expect(calls.filter((call) => call.url.endsWith("/manifest.json"))).toHaveLength(1);
  });

  it("discards the speculative HEAD on a redirected manifest and probes the actual Quest URL", async () => {
    const runtime = await freshRuntimeModule();
    // Predicted (actor) sibling exists; the redirected (actual) sibling does not.
    const calls = installFetch(immediateFetch({
      manifestUrl: REDIRECTED_MANIFEST_URL,
      headOk: (url) => url.includes("/lod/actor/"),
    }));
    await expect(runtime.resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 5.6, search: "", userAgent: OCULUS_UA },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/redirected/tiers/approach.glb",
      tier: 1,
    });
    expect(calls.filter((call) => call.method === "HEAD").map((call) => call.url)).toEqual([
      "https://example.test/generated-humanoids/lod/actor/tiers/approach.quest.glb",
      "https://example.test/generated-humanoids/lod/redirected/tiers/approach.quest.glb",
    ]);
  });

  it("loads the redirected Quest sibling when the sequential HEAD on the actual URL finds it", async () => {
    const runtime = await freshRuntimeModule();
    const calls = installFetch(immediateFetch({ manifestUrl: REDIRECTED_MANIFEST_URL, headOk: true }));
    await expect(runtime.resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 5.6, search: "", userAgent: OCULUS_UA },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/redirected/tiers/approach.quest.glb",
      tier: 1,
    });
    expect(calls.filter((call) => call.method === "HEAD")).toHaveLength(2);
  });

  it("starts no requests for provably-full sync cases", async () => {
    const runtime = await freshRuntimeModule();
    const calls = installFetch(immediateFetch());
    await expect(runtime.resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 1, search: "", userAgent: OCULUS_UA },
    )).resolves.toEqual({ url: FULL, tier: 0 });
    await expect(runtime.resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "?openclinxrBodyLod=0", userAgent: OCULUS_UA },
    )).resolves.toEqual({ url: FULL, tier: 0 });
    await expect(runtime.resolveBodyLodInitialLoad(
      { assetPath: "/meshes/prop.glb", distanceM: 20, search: "", userAgent: OCULUS_UA },
    )).resolves.toEqual({ url: "/meshes/prop.glb", tier: 0 });
    expect(calls).toHaveLength(0);
  });

  it("keeps injected loadCatalog/tierExists seams on the sequential path with no global fetch", async () => {
    const runtime = await freshRuntimeModule();
    const calls = installFetch(immediateFetch());
    const loadCatalog = vi.fn(async () => ({ catalog, url: new URL(MANIFEST_URL) }));
    const tierExists = vi.fn(async (_url: URL) => true);
    await expect(runtime.resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "", userAgent: OCULUS_UA },
      { loadCatalog, tierExists },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/room.quest.glb",
      tier: 2,
    });
    expect(loadCatalog).toHaveBeenCalledTimes(1);
    expect(loadCatalog).toHaveBeenCalledWith("/generated-humanoids/lod/actor/manifest.json");
    expect(tierExists).toHaveBeenCalledTimes(1);
    expect(tierExists.mock.calls[0]?.[0].href).toBe(
      "https://example.test/generated-humanoids/lod/actor/tiers/room.quest.glb",
    );
    expect(calls).toHaveLength(0);
  });
});

describe("body LOD catalog index prefetch (IS-80 R2)", () => {
  it("warms only the index, once, and the first actor load reuses it", async () => {
    const runtime = await freshRuntimeModule();
    const index = deferred<Response>();
    const calls = installFetch((url, method) => {
      if (url.includes("/lod/index.json")) return index.promise;
      if (method === "HEAD") return fakeResponse({ ok: true });
      return fakeResponse({ json: catalog, url: MANIFEST_URL });
    });

    const first = runtime.prefetchBodyLodCatalogIndex();
    const second = runtime.prefetchBodyLodCatalogIndex();
    expect(calls).toEqual([{ url: "/generated-humanoids/lod/index.json", method: "GET" }]);

    index.resolve(fakeResponse({ json: { stems: ["actor"] } }));
    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);

    await expect(runtime.resolveBodyLodInitialLoad(
      { assetPath: FULL, distanceM: 20, search: "", userAgent: DESKTOP_UA },
    )).resolves.toEqual({
      url: "https://example.test/generated-humanoids/lod/actor/tiers/room.glb",
      tier: 2,
    });
    expect(calls.filter((call) => call.url.includes("/lod/index.json"))).toHaveLength(1);
    expect(calls.filter((call) => call.url.endsWith("/manifest.json"))).toHaveLength(1);
  });

  it("resolves even when the index fetch fails", async () => {
    const runtime = await freshRuntimeModule();
    installFetch(() => Promise.reject(new Error("network down")));
    await expect(runtime.prefetchBodyLodCatalogIndex()).resolves.toBeUndefined();
  });
});
