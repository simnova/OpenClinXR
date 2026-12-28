import {
  loadHumanoidLodCatalog,
  resolveHumanoidLodSelection,
  type HumanoidLodCatalog,
  type HumanoidLodTier,
} from "@openclinxr/station-humanoid-lod";
import { selectLodTier } from "@openclinxr/xr-scene/lod";
import { type Camera, type Group, type Object3D, Vector3 } from "three";
import { createSkinShadeGLTFLoader } from "@openclinxr/xr-scene/skin-shade-loader";
import { swapHumanoidLodTier } from "./humanoid-lod-swap.js";

/** Full to 3 m, approach to 7 m, room beyond: no tier change visible at either switch in the 2026-12-15 ED spouse gate (body-lod-gate-capture.ts). */
export const BODY_LOD_THRESHOLDS_M = [3.0, 7.0] as const;

const TIER_BY_INDEX = ["full", "approach", "room"] as const satisfies readonly HumanoidLodTier[];
export type BodyLodTierIndex = 0 | 1 | 2;

export type BodyLodReadback = {
  stem: string;
  tier: BodyLodTierIndex;
  distanceM: number;
  catalog: boolean;
};

/**
 * Distant-tier asset variant. "high" is the default shipped room/approach tier (source-resolution
 * textures for the server-rendered OpenCloudXR Mac path); "quest" is the selective 2048 px
 * non-skin sibling tier for native Quest only.
 */
export type BodyLodAssetVariant = "quest" | "high";

export type BodyLodQueryConfig = {
  enabled: boolean;
  forceTier: BodyLodTierIndex | null;
  assets: BodyLodAssetVariant;
};

type CatalogRecord = { catalog: HumanoidLodCatalog; url: URL };
type ActorInput = { actorId: string; root: Group };
type ActorState = {
  actorId: string;
  root: Group;
  stem: string;
  currentTier: BodyLodTierIndex;
  desiredTier: BodyLodTierIndex;
  distanceM: number;
  catalog: CatalogRecord | null | undefined;
  pending: Promise<void> | null;
};

export type BodyLodRuntimeDependencies = {
  loadCatalog?: (url: string) => Promise<CatalogRecord | null>;
  loadTierRoot?: (url: URL) => Promise<Object3D>;
  swapTier?: typeof swapHumanoidLodTier;
  /** Factory-default distant-tier variant; per-update `assets` overrides it. */
  assets?: BodyLodAssetVariant;
  search?: string;
  userAgent?: string;
};

/**
 * Stems with a shipped catalog. One fetch per page. The default catalog loader starts the
 * manifest fetch in parallel with this index (IS-80 R1), so a stem outside the index costs one
 * wasted manifest request instead of the sequential hop.
 */
export const BODY_LOD_INDEX_URL = "/generated-humanoids/lod/index.json";
let catalogIndex: Promise<ReadonlySet<string>> | null = null;

function catalogStems(): Promise<ReadonlySet<string>> {
  catalogIndex ??= fetch(BODY_LOD_INDEX_URL)
    .then((response) => (response.ok ? response.json() : { stems: [] }))
    .then((data: unknown) => {
      const stems = (data as { stems?: unknown }).stems;
      return new Set(Array.isArray(stems) ? stems.filter((stem): stem is string => typeof stem === "string") : []);
    });
  return catalogIndex;
}

/**
 * Warm the shared shipped-stem index fetch (IS-80 R2). Starts no manifest or GLB request.
 * Callers should invoke this only once a learner bundle has been accepted; the underlying
 * fetch is cached for the page either way. Never rejects: index failure leaves actors on the
 * full-GLB fallback exactly as the on-demand fetch would.
 */
export function prefetchBodyLodCatalogIndex(): Promise<void> {
  return catalogStems().then(() => undefined, () => undefined);
}

async function defaultCatalogLoader(url: string): Promise<CatalogRecord | null> {
  // F4: a built bundle's catalog is served by URL from its own slot; the
  // shipped stem index never gates it.
  if (url.includes("/built-bundle/lod/")) return loadHumanoidLodCatalog(url);
  const stem = /\/lod\/([^/]+)\/manifest\.json$/u.exec(url)?.[1];
  if (!stem) return null;
  // Index and manifest start together; the membership decision still gates use of the manifest.
  const indexPromise = catalogStems();
  const manifestSettled = loadHumanoidLodCatalog(url).then(
    (catalog) => ({ ok: true as const, catalog }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  const stems = await indexPromise;
  if (!stems.has(stem)) return null;
  const manifest = await manifestSettled;
  if (!manifest.ok) throw manifest.error;
  return manifest.catalog;
}

async function defaultTierRootLoader(url: URL): Promise<Object3D> {
  return (await createSkinShadeGLTFLoader().loadAsync(url.href)).scene;
}

function actorCatalogIdentity(assetPath: unknown): { stem: string; catalogUrl: string } | null {
  if (typeof assetPath !== "string") return null;
  const pathname = assetPath.split(/[?#]/u, 1)[0] ?? "";
  const match = /^\/generated-humanoids\/([^/]+)\.glb$/u.exec(pathname);
  if (!match?.[1]) return null;
  return {
    stem: match[1],
    catalogUrl: `/generated-humanoids/lod/${match[1]}/manifest.json`,
  };
}

function distanceToActorHead(camera: Camera, root: Group): number {
  const cameraPosition = camera.getWorldPosition(new Vector3());
  let head: Object3D | null = null;
  root.traverse((object) => {
    if (head === null && /^head$/iu.test(object.name)) head = object;
  });
  const target = head
    ? (head as Object3D).getWorldPosition(new Vector3())
    : root.getWorldPosition(new Vector3()).add(new Vector3(0, 1.6, 0));
  return cameraPosition.distanceTo(target);
}

function tierIndex(value: number): BodyLodTierIndex {
  return Math.min(2, Math.max(0, Math.trunc(value))) as BodyLodTierIndex;
}

/** Stem for a shipped actor GLB, or null when the path is not a catalog-candidate actor asset. */
export function bodyLodAssetStem(assetPath: string): string | null {
  return actorCatalogIdentity(assetPath)?.stem ?? null;
}

/** World-space distance from the camera to the slot's head height (slot origin + 1.6 m). Null without a camera. */
export function spawnDistanceToSlotHeadM(slot: Group, camera: Camera | null | undefined): number | null {
  if (!camera) return null;
  const head = slot.getWorldPosition(new Vector3()).add(new Vector3(0, 1.6, 0));
  return camera.getWorldPosition(new Vector3()).distanceTo(head);
}

export type BodyLodInitialLoad = { url: string; tier: BodyLodTierIndex };

/**
 * Pick the GLB to load for an actor slot before the first fetch. A catalog stem loads only the
 * body tier matching the spawn distance (no full GLB download); anything else loads the full asset.
 * The returned tier seeds the runtime so it swaps up when the learner nears instead of re-seeding 0.
 */
/**
 * Synchronous fast path: every provably-full case (disabled, no camera and no forced tier,
 * non-actor path, near tier 0) decides without I/O so the loader call stays synchronous.
 * Returns null only when a tier might load and the catalog fetch must run.
 */
export type BodyLodInitialLoadInput = {
  assetPath: string;
  distanceM: number | null;
  search: string;
  /** Page user agent for Quest-tier selection; defaults to the global navigator user agent. */
  userAgent?: string;
  /**
   * Deepest tier the first GLB may be. A supine actor's contact solve reads the body's vertices: the
   * approach tier keeps the full vertex arrays and solves the same pose, the room tier is re-meshed
   * and solved Aisha's head 34 degrees off full. Such actors spawn at approach and swap down in place.
   */
  maxInitialTier?: BodyLodTierIndex;
};

function pickInitialTier(input: BodyLodInitialLoadInput, forceTier: BodyLodTierIndex | null): BodyLodTierIndex {
  const picked = forceTier
    ?? tierIndex(selectLodTier(input.distanceM ?? 0, BODY_LOD_THRESHOLDS_M, -1, { presenting: false }));
  return tierIndex(Math.min(picked, input.maxInitialTier ?? 2));
}

export function tryResolveBodyLodInitialLoadSync(input: BodyLodInitialLoadInput): BodyLodInitialLoad | null {
  const full = { url: input.assetPath, tier: 0 as BodyLodTierIndex };
  const config = readBodyLodQueryConfig(input.search, input.userAgent);
  if (!config.enabled) return full;
  if (input.distanceM === null && config.forceTier === null) return full;
  if (input.distanceM === null) return null;
  const identity = actorCatalogIdentity(input.assetPath);
  if (!identity) return full;
  if (pickInitialTier(input, config.forceTier) === 0) return full;
  return null;
}

/**
 * Predicted shipped tier URL before the manifest arrives. Catalog validation pins every tier
 * URL to exactly `tiers/<tier>.glb` relative to the manifest, so the prediction is exact
 * unless the manifest response URL redirects elsewhere (handled by the caller).
 */
function predictedShippedTierUrl(manifestUrl: string, tier: HumanoidLodTier): URL | null {
  try {
    const href = typeof window !== "undefined" && window.location.href
      ? window.location.href
      : typeof document !== "undefined" && document.baseURI
        ? document.baseURI
        : undefined;
    const absoluteManifest = new URL(manifestUrl, href ?? "http://localhost/");
    return new URL(`tiers/${tier}.glb`, absoluteManifest);
  } catch {
    return null;
  }
}

export async function resolveBodyLodInitialLoad(
  input: BodyLodInitialLoadInput,
  dependencies: {
    loadCatalog?: (url: string) => Promise<CatalogRecord | null>;
    tierExists?: (url: URL) => Promise<boolean>;
  } = {},
): Promise<BodyLodInitialLoad> {
  const full = { url: input.assetPath, tier: 0 as BodyLodTierIndex };
  const sync = tryResolveBodyLodInitialLoadSync(input);
  if (sync) return sync;
  const config = readBodyLodQueryConfig(input.search, input.userAgent);
  const identity = actorCatalogIdentity(input.assetPath);
  if (input.distanceM === null || !identity) return full;
  const picked = pickInitialTier(input, config.forceTier);
  if (picked === 0) return full;
  const tier = TIER_BY_INDEX[picked];
  // IS-80 R1, default fetch paths only: start the predicted Quest HEAD probe now, in parallel
  // with the index+manifest fetches defaultCatalogLoader starts below. Injected seams keep the
  // historical sequential calls exactly. The speculative result is used only when the catalog
  // validates, the stem is in the index, and the actual quest URL matches the prediction.
  let speculativeHead: Promise<boolean> | null = null;
  let predictedQuestUrl: URL | null = null;
  if (!dependencies.loadCatalog && !dependencies.tierExists) {
    const predictedBaseUrl = predictedShippedTierUrl(identity.catalogUrl, tier);
    const predictedQuest = predictedBaseUrl
      ? bodyLodTierUrlForVariant(predictedBaseUrl, tier, config.assets)
      : null;
    if (predictedQuest && predictedBaseUrl && predictedQuest.href !== predictedBaseUrl.href) {
      predictedQuestUrl = predictedQuest;
      speculativeHead = defaultBodyLodTierExists(predictedQuest).catch((): boolean => false);
    }
  }
  const loadCatalog = dependencies.loadCatalog ?? defaultCatalogLoader;
  const catalog = await loadCatalog(identity.catalogUrl).catch((): null => null);
  if (!catalog) return full;
  const baseUrl = resolveHumanoidLodSelection(catalog.catalog, catalog.url, { tier }).asset.url;
  const questUrl = bodyLodTierUrlForVariant(baseUrl, tier, config.assets);
  let url = questUrl;
  if (questUrl.href !== baseUrl.href) {
    // A stem with no Quest sibling keeps the high-quality tier instead of failing on a 404.
    if (speculativeHead && predictedQuestUrl?.href === questUrl.href) {
      if (!(await speculativeHead)) url = baseUrl;
    } else {
      // Redirected manifest (or prediction unavailable): discard any speculative probe of the
      // predicted URL and probe the actual quest URL, as before.
      const tierExists = dependencies.tierExists ?? defaultBodyLodTierExists;
      const exists = await tierExists(questUrl).catch((): boolean => false);
      if (!exists) url = baseUrl;
    }
  }
  return { url: url.href, tier: picked };
}

function initialTierFor(root: Group): BodyLodTierIndex {
  const raw = root.userData["openClinXrBodyLodInitialTier"];
  return raw === 0 || raw === 1 || raw === 2 ? raw : 0;
}

function pageUserAgent(explicit?: string): string {
  if (explicit !== undefined) return explicit;
  return typeof navigator !== "undefined" ? navigator.userAgent : "";
}

function pageSearch(explicit?: string): string {
  if (explicit !== undefined) return explicit;
  return typeof window !== "undefined" ? window.location.search : "";
}

/**
 * Variant for distant tiers: ?openclinxrBodyLodAssets=quest|high wins; otherwise native Quest is
 * the OculusBrowser user agent. OpenCloudXR renders server-side on the Mac, so its page user agent
 * is never OculusBrowser and it keeps the high-quality tiers.
 */
export function resolveBodyLodAssetVariant(search?: string, userAgent?: string): BodyLodAssetVariant {
  const param = new URLSearchParams(pageSearch(search)).get("openclinxrBodyLodAssets");
  if (param === "quest" || param === "high") return param;
  return /OculusBrowser/u.test(pageUserAgent(userAgent)) ? "quest" : "high";
}

const SHIPPED_DISTANT_TIER_PATH = /^\/generated-humanoids\/lod\/[^/]+\/tiers\/(?:room|approach)\.glb$/u;

/**
 * Quest sibling URL for a shipped room/approach tier, or the URL unchanged. Only catalog URLs under
 * /generated-humanoids/lod/<stem>/tiers/ are rewritten: built-bundle catalogs keep their own tiers.
 */
export function bodyLodTierUrlForVariant(
  url: URL,
  tier: HumanoidLodTier,
  assets: BodyLodAssetVariant,
): URL {
  if (assets !== "quest" || tier === "full" || !SHIPPED_DISTANT_TIER_PATH.test(url.pathname)) return url;
  const rewritten = new URL(url.href);
  rewritten.pathname = url.pathname.replace(/\/(room|approach)\.glb$/u, "/$1.quest.glb");
  return rewritten;
}

async function defaultBodyLodTierExists(url: URL): Promise<boolean> {
  try {
    return (await fetch(url, { method: "HEAD" })).ok;
  } catch {
    return false;
  }
}

export function readBodyLodQueryConfig(search: string, userAgent?: string): BodyLodQueryConfig {
  const params = new URLSearchParams(search);
  const forced = params.get("openclinxrBodyLodForceTier");
  return {
    enabled: params.get("openclinxrBodyLod") !== "0",
    forceTier: forced === "0" || forced === "1" || forced === "2"
      ? Number(forced) as BodyLodTierIndex
      : null,
    assets: resolveBodyLodAssetVariant(search, userAgent),
  };
}

/** Owns catalog/tier caches and performs identity-preserving swaps for all live actor roots. */
export function createHumanoidBodyLodRuntime(dependencies: BodyLodRuntimeDependencies = {}) {
  const loadCatalog = dependencies.loadCatalog ?? defaultCatalogLoader;
  const loadTierRoot = dependencies.loadTierRoot ?? defaultTierRootLoader;
  const swapTier = dependencies.swapTier ?? swapHumanoidLodTier;
  const defaultAssets: BodyLodAssetVariant = dependencies.assets
    ?? resolveBodyLodAssetVariant(dependencies.search, dependencies.userAgent);
  const catalogCache = new Map<string, Promise<CatalogRecord | null>>();
  const tierCache = new Map<string, Promise<Object3D>>();
  const failedTiers = new Set<string>();
  const actors = new Map<string, ActorState>();

  function catalogFor(stem: string, url: string): Promise<CatalogRecord | null> {
    const cached = catalogCache.get(stem);
    if (cached) return cached;
    const pending = loadCatalog(url).catch((error: unknown) => {
      catalogCache.delete(stem);
      throw error;
    });
    catalogCache.set(stem, pending);
    return pending;
  }

  function tierRootFor(url: URL): Promise<Object3D> {
    // Keyed by the resolved URL so the Quest sibling and the high-quality tier cache separately.
    const key = url.href;
    const cached = tierCache.get(key);
    if (cached) return cached;
    const pending = loadTierRoot(url).catch((error: unknown) => {
      tierCache.delete(key);
      throw error;
    });
    tierCache.set(key, pending);
    return pending;
  }

  function ensureCatalog(state: ActorState, catalogUrl: string): void {
    if (state.catalog !== undefined || state.pending) return;
    state.pending = catalogFor(state.stem, catalogUrl).then((catalog) => {
      state.catalog = catalog;
    }).catch((error: unknown) => {
      // Any failure other than 404 (bad JSON, SPA fallback, network) disables LOD for this actor
      // instead of refetching every frame.
      console.warn("[ui-xr] body LOD catalog unavailable", state.stem, error);
      state.catalog = null;
    }).finally(() => {
      state.pending = null;
    });
  }

  function ensureTier(state: ActorState, assets: BodyLodAssetVariant): void {
    if (!state.catalog || state.pending || state.currentTier === state.desiredTier) return;
    const requested = state.desiredTier;
    const tier = TIER_BY_INDEX[requested];
    // The full tier is the shipped actor GLB (the catalog pins its sha256 as the source); catalogs ship only
    // room and approach, and the browser cache already holds the full bytes.
    const baseUrl = tier === "full"
      ? new URL(String(state.root.userData["openClinXrAssetPath"]), state.catalog.url)
      : resolveHumanoidLodSelection(state.catalog.catalog, state.catalog.url, { tier }).asset.url;
    const questUrl = bodyLodTierUrlForVariant(baseUrl, tier, assets);
    const fallbackUrl = questUrl.href !== baseUrl.href ? baseUrl : null;
    let url = questUrl;
    if (fallbackUrl && failedTiers.has(url.href)) url = fallbackUrl;
    if (failedTiers.has(url.href)) return;
    const requestedUrl = url;
    const loadPromise = !fallbackUrl || requestedUrl.href === fallbackUrl.href
      ? tierRootFor(requestedUrl)
      : tierRootFor(requestedUrl).catch((error: unknown) => {
        // Missing Quest sibling: use the high-quality tier for this and later swaps.
        failedTiers.add(requestedUrl.href);
        console.warn("[ui-xr] body LOD Quest tier unavailable; using high-quality tier", state.stem, tier, error);
        return tierRootFor(fallbackUrl);
      });
    state.pending = loadPromise.then((tierRoot) => {
      if (actors.get(state.actorId) !== state || state.desiredTier !== requested) return;
      swapTier(state.root, tierRoot);
      state.currentTier = requested;
    }).catch((error: unknown) => {
      // Keep the current live tier and never retry this tier in this session.
      failedTiers.add(requestedUrl.href);
      if (fallbackUrl) failedTiers.add(fallbackUrl.href);
      console.warn("[ui-xr] body LOD tier unavailable", state.stem, tier, error);
    }).finally(() => {
      state.pending = null;
    });
  }

  function update(input: {
    actors: readonly ActorInput[];
    camera: Camera;
    presenting: boolean;
    enabled?: boolean;
    forceTier?: BodyLodTierIndex | null;
    assets?: BodyLodAssetVariant;
  }): Record<string, BodyLodReadback> {
    const readback: Record<string, BodyLodReadback> = {};
    for (const actor of input.actors) {
      // F4: a built-bundle actor stamps its catalog URL on the root at load;
      // that closed URL wins over the shipped stem derivation.
      const catalogOverride = actor.root.userData["openClinXrBodyLodCatalogUrl"];
      const identity =
        (typeof catalogOverride === "string" && catalogOverride.length > 0
          ? { stem: `built-bundle:${actor.actorId}`, catalogUrl: catalogOverride }
          : null) ??
        actorCatalogIdentity(actor.root.userData["openClinXrAssetPath"]);
      if (!identity) continue;
      let state = actors.get(actor.actorId);
      if (!state || state.root !== actor.root || state.stem !== identity.stem) {
        // Slots whose first GLB was already a distance tier (see resolveBodyLodInitialLoad) carry it
        // on the root so the first update keeps showing it and only swaps up when the learner nears.
        const initialTier = initialTierFor(actor.root);
        state = {
          actorId: actor.actorId, root: actor.root, stem: identity.stem, currentTier: initialTier, desiredTier: initialTier,
          distanceM: 0, catalog: undefined, pending: null,
        };
        actors.set(actor.actorId, state);
      }
      state.distanceM = distanceToActorHead(input.camera, actor.root);
      if (input.enabled !== false) {
        state.desiredTier = input.forceTier ?? tierIndex(selectLodTier(
          state.distanceM,
          BODY_LOD_THRESHOLDS_M,
          state.currentTier,
          { presenting: input.presenting },
        ));
        ensureCatalog(state, identity.catalogUrl);
        ensureTier(state, input.assets ?? defaultAssets);
      }
      readback[actor.actorId] = {
        stem: state.stem,
        tier: state.currentTier,
        distanceM: state.distanceM,
        catalog: state.catalog !== null && state.catalog !== undefined,
      };
    }
    return readback;
  }

  function snapshot(): Record<string, BodyLodReadback> {
    return Object.fromEntries([...actors].map(([actorId, state]) => [actorId, {
      stem: state.stem,
      tier: state.currentTier,
      distanceM: state.distanceM,
      catalog: state.catalog !== null && state.catalog !== undefined,
    }]));
  }

  return { update, snapshot };
}
