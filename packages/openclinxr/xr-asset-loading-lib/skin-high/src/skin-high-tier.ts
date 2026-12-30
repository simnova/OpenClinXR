/**
 * Runtime progressive 4K skin tier for OpenCloudXR / desktop rendering.
 *
 * The shipped GLBs embed a 2048x2048 skin set, which stays untouched on
 * native Quest (OculusBrowser). On server-GPU / desktop runtimes this
 * module swaps in a per-stem 4K set described by a skin-high manifest,
 * in place on the existing skin materials — never cloning them, never
 * re-running applySkinShade, so loader-installed program hooks survive.
 * Every failure path is silent: the embedded tier simply stays.
 *
 * `skinShadeInstalled` is not exported by `@openclinxr/xr-scene` (verified
 * against its entrypoint), so skin materials are found by name only.
 */
import {
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  type Object3D,
  RepeatWrapping,
  SRGBColorSpace,
  type Texture,
  TextureLoader,
} from "three";

export type SkinTier = "standard" | "high";

const SKIN_HIGH_MANIFEST_SCHEMA = "openclinxr.skin-high.v1";

export interface SkinHighManifest {
  schema: "openclinxr.skin-high.v1";
  stem: string;
  resolution: number;
  textures: { albedo: string; normal: string; roughness: string };
  materialTuning?: { roughness?: number; normalScale?: number; envMapIntensity?: number };
}

export interface UpgradeHumanoidSkinToHighTierOptions {
  humanoid: Object3D & { userData: Record<string, unknown> };
  assetPath: string;
  actorId?: string;
  tier?: SkinTier;
  baseUrl?: string;
  /** Manifest of this person's own pack (people built from a case); skips the shipped index. */
  packManifestUrl?: string | undefined;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  loadTexture?: (url: string) => Promise<Texture>;
  maxAnisotropy?: number;
}

export type UpgradeHumanoidSkinToHighTierResult =
  | { status: "skipped"; tier: SkinTier; stem: string | null }
  | { status: "unavailable"; tier: SkinTier; stem: string | null }
  | { status: "aborted"; tier: SkinTier; stem: string | null }
  | { status: "no_skin_material"; tier: SkinTier; stem: string | null }
  | {
      status: "upgraded";
      tier: "high";
      stem: string;
      resolution: number;
      appliedMaterials: number;
      loadMs: number;
    };

type SkinTierStamp = Record<string, unknown>;

function resolveSkinTier(input?: { search?: string; userAgent?: string }): SkinTier {
  const search = input?.search
    ?? (typeof window !== "undefined" ? (window.location?.search ?? "") : "");
  let skinTierParam: string | null = null;
  try {
    for (const [key, value] of new URLSearchParams(search)) {
      if (key.toLowerCase() === "skintier") {
        skinTierParam = value;
        break;
      }
    }
  } catch {
    skinTierParam = null;
  }
  const requested = skinTierParam?.trim().toLowerCase();
  if (requested === "standard" || requested === "quest" || requested === "2k") {
    return "standard";
  }
  if (requested === "high" || requested === "4k") {
    return "high";
  }
  const ua = input?.userAgent
    ?? (typeof navigator !== "undefined" ? (navigator.userAgent ?? "") : "");
  if (/OculusBrowser/i.test(ua)) {
    return "standard";
  }
  return "high";
}

function skinHighStemFromAssetPath(assetPath: string): string | null {
  if (typeof assetPath !== "string" || assetPath.length === 0) {
    return null;
  }
  const cutIndex = assetPath.search(/[?#]/);
  const pathOnly = cutIndex >= 0 ? assetPath.slice(0, cutIndex) : assetPath;
  // A motion-bind file is the same person with movement clips; it wears the same skin.
  const match = /(?:^|\/)(?:generated-humanoids\/([^/]+)|humanoids\/candidates\/([^/]+)\.motion-bind)\.glb$/i.exec(pathOnly);
  if (!match) {
    return null;
  }
  const stem = match[1] ?? match[2] ?? "";
  if (!stem.toLowerCase().startsWith("mpfb-")) {
    return null;
  }
  return stem;
}

function findSkinMaterials(
  root: Object3D,
): Array<MeshStandardMaterial | MeshPhysicalMaterial> {
  const found: Array<MeshStandardMaterial | MeshPhysicalMaterial> = [];
  const seen = new Set<MeshStandardMaterial | MeshPhysicalMaterial>();
  const consider = (material: unknown): void => {
    if (!(material instanceof MeshStandardMaterial) && !(material instanceof MeshPhysicalMaterial)) {
      return;
    }
    const typed = material as MeshStandardMaterial | MeshPhysicalMaterial;
    if (seen.has(typed)) {
      return;
    }
    const name = typed.name ?? "";
    const isSkin = /^mpfb_skin/i.test(name)
      || (/skin/i.test(name) && !/^openclinxr_hidden/i.test(name));
    if (!isSkin) {
      return;
    }
    seen.add(typed);
    found.push(typed);
  };
  root.traverse((object) => {
    const material = (object as { material?: unknown }).material;
    if (Array.isArray(material)) {
      for (const entry of material) {
        consider(entry);
      }
    } else if (material !== undefined && material !== null) {
      consider(material);
    }
  });
  return found;
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function disposeTextures(textures: Iterable<Texture | null | undefined>): void {
  const seen = new Set<Texture>();
  for (const texture of textures) {
    if (!texture || seen.has(texture)) {
      continue;
    }
    seen.add(texture);
    try {
      texture.dispose();
    } catch {
      // Disposal is best-effort cleanup on an already-failed upgrade.
    }
  }
}

function resolveTextureUrl(baseUrl: string, stem: string, texturePath: string): string {
  if (
    texturePath.startsWith("/")
    || texturePath.startsWith("data:")
    || texturePath.startsWith("blob:")
    || /^[a-z][a-z0-9+.-]*:/i.test(texturePath)
  ) {
    return texturePath;
  }
  const base = baseUrl.replace(/\/+$/, "");
  return `${base}/${stem}/${texturePath}`;
}

/** A pack file next to its manifest, keeping the manifest's query (the faculty preview flag). */
function besideManifest(manifestUrl: string, file: string): string {
  const cut = manifestUrl.indexOf("?");
  const path = cut < 0 ? manifestUrl : manifestUrl.slice(0, cut);
  return `${path.slice(0, path.lastIndexOf("/") + 1)}${file}${cut < 0 ? "" : manifestUrl.slice(cut)}`;
}

function isSkinHighManifest(value: unknown): value is SkinHighManifest {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  if (candidate["schema"] !== SKIN_HIGH_MANIFEST_SCHEMA) {
    return false;
  }
  const textures = candidate["textures"];
  if (typeof textures !== "object" || textures === null) {
    return false;
  }
  const record = textures as Record<string, unknown>;
  return ["albedo", "normal", "roughness"].every(
    (key) => typeof record[key] === "string" && (record[key] as string).length > 0,
  );
}

/**
 * Stems with a materialized 4K pack, per `baseUrl`. Mirrors `BODY_LOD_INDEX_URL`
 * in body-lod-runtime.ts: one `index.json` fetch gates every per-stem manifest
 * fetch, so actors without a pack never request (and 404 on) a manifest.
 * Cached only for the default global fetch; a custom `fetchImpl` (tests)
 * always fetches fresh so cases stay isolated and deterministic.
 */
const skinHighIndexCache = new Map<string, Promise<ReadonlySet<string>>>();


type SkinHighFetch = (url: string, init?: RequestInit) => Promise<Response>;

async function fetchSkinHighIndexStems(
  fetchImpl: SkinHighFetch,
  indexUrl: string,
  signal?: AbortSignal,
): Promise<ReadonlySet<string>> {
  try {
    const response = signal ? await fetchImpl(indexUrl, { signal }) : await fetchImpl(indexUrl);
    if (!response?.ok) {
      return new Set<string>();
    }
    const data: unknown = await response.json();
    if (typeof data !== "object" || data === null) {
      return new Set<string>();
    }
    const stems = (data as { stems?: unknown }).stems;
    return new Set(
      Array.isArray(stems)
        ? stems.filter((stem): stem is string => typeof stem === "string")
        : [],
    );
  } catch {
    return new Set<string>();
  }
}

function skinHighIndexStems(
  normalizedBaseUrl: string,
  fetchImpl: SkinHighFetch,
  signal: AbortSignal | undefined,
  useCache: boolean,
): Promise<ReadonlySet<string>> {
  const indexUrl = `${normalizedBaseUrl}/index.json`;
  if (!useCache) {
    return fetchSkinHighIndexStems(fetchImpl, indexUrl, signal);
  }
  const cached = skinHighIndexCache.get(normalizedBaseUrl);
  if (cached) {
    return cached;
  }
  // No signal on the cached fetch: one caller's abort must not poison the shared index.
  const pending = fetchSkinHighIndexStems(fetchImpl, indexUrl, undefined);
  skinHighIndexCache.set(normalizedBaseUrl, pending);
  return pending;
}

export async function upgradeHumanoidSkinToHighTier(
  options: UpgradeHumanoidSkinToHighTierOptions,
): Promise<UpgradeHumanoidSkinToHighTierResult> {
  const startMs = nowMs();
  const tier: SkinTier = options.tier ?? resolveSkinTier();
  const packUrl = options.packManifestUrl;
  const stem = packUrl === undefined ? skinHighStemFromAssetPath(options.assetPath) : (options.actorId ?? "built-person");
  const baseUrl = options.baseUrl ?? "/generated-humanoids/skin-high";
  const windowKey = options.actorId ?? stem ?? "unknown";
  let loadedTextures: Texture[] = [];
  let applied = false;

  const stamp = <T extends SkinTierStamp>(record: T): T => {
    try {
      (options.humanoid.userData as Record<string, unknown>)["openClinXrSkinTier"] = record;
    } catch {
      // A frozen userData must not turn the silent upgrade into a throw.
    }
    if (typeof window !== "undefined") {
      try {
        const host = window as unknown as { __openClinXrSkinTier?: unknown };
        const existing = host.__openClinXrSkinTier;
        if (
          typeof existing !== "object"
          || existing === null
          || Array.isArray(existing)
        ) {
          host.__openClinXrSkinTier = {};
        }
        (host.__openClinXrSkinTier as Record<string, unknown>)[windowKey] = record;
      } catch {
        // Readback publication is best-effort; the userData stamp stands.
      }
    }
    return record;
  };

  const unavailable = (): UpgradeHumanoidSkinToHighTierResult =>
    stamp({ tier, stem, status: "unavailable" }) as unknown as UpgradeHumanoidSkinToHighTierResult;

  const aborted = (): UpgradeHumanoidSkinToHighTierResult =>
    stamp({ tier, stem, status: "aborted" }) as unknown as UpgradeHumanoidSkinToHighTierResult;

  try {
    if (!stem || tier === "standard") {
      const skipped = stamp({ tier, stem, status: "skipped" });
      return skipped as unknown as UpgradeHumanoidSkinToHighTierResult;
    }

    const usingDefaultFetch = !options.fetchImpl;
    const fetchImpl = options.fetchImpl
      ?? (typeof fetch === "function"
        ? (url: string, init?: RequestInit) => fetch(url, init)
        : undefined);
    if (!fetchImpl) {
      return unavailable();
    }

    const normalizedBaseUrl = baseUrl.replace(/\/+$/, "");
    if (packUrl === undefined) {
      const indexStems = await skinHighIndexStems(
        normalizedBaseUrl,
        fetchImpl,
        options.signal,
        usingDefaultFetch,
      );
      if (options.signal?.aborted) {
        return aborted();
      }
      if (!indexStems.has(stem)) {
        return unavailable();
      }
    }

    const manifestUrl = packUrl ?? `${normalizedBaseUrl}/${stem}/manifest.json`;
    let response: Response;
    try {
      response = options.signal
        ? await fetchImpl(manifestUrl, { signal: options.signal })
        : await fetchImpl(manifestUrl);
    } catch {
      return options.signal?.aborted ? aborted() : unavailable();
    }
    if (options.signal?.aborted) {
      return aborted();
    }
    if (!response?.ok) {
      return unavailable();
    }

    let manifestRaw: unknown;
    try {
      manifestRaw = await response.json();
    } catch {
      return unavailable();
    }
    if (!isSkinHighManifest(manifestRaw)) {
      return unavailable();
    }
    const manifest = manifestRaw;

    const textureLoader = new TextureLoader();
    const loadTexture = options.loadTexture
      ?? ((url: string) => textureLoader.loadAsync(url));
    const textureUrl = (file: string): string =>
      packUrl === undefined ? resolveTextureUrl(baseUrl, stem, file) : besideManifest(packUrl, file);
    const settled = await Promise.allSettled([
      loadTexture(textureUrl(manifest.textures.albedo)),
      loadTexture(textureUrl(manifest.textures.normal)),
      loadTexture(textureUrl(manifest.textures.roughness)),
    ]);
    const fulfilledTextures = settled
      .filter((entry): entry is PromiseFulfilledResult<Texture> => entry.status === "fulfilled")
      .map((entry) => entry.value);
    loadedTextures = fulfilledTextures;
    if (settled.some((entry) => entry.status === "rejected")) {
      disposeTextures(fulfilledTextures);
      loadedTextures = [];
      return options.signal?.aborted ? aborted() : unavailable();
    }
    if (fulfilledTextures.length !== 3) {
      disposeTextures(fulfilledTextures);
      loadedTextures = [];
      return unavailable();
    }
    const [albedoTex, normalTex, roughnessTex] = fulfilledTextures as [
      Texture,
      Texture,
      Texture,
    ];
    const newTextures = [albedoTex, normalTex, roughnessTex];

    const anisotropy = options.maxAnisotropy ?? 4;
    for (const texture of newTextures) {
      texture.flipY = false;
      texture.wrapS = RepeatWrapping;
      texture.wrapT = RepeatWrapping;
      texture.anisotropy = anisotropy;
      texture.needsUpdate = true;
    }
    albedoTex.colorSpace = SRGBColorSpace;
    normalTex.colorSpace = NoColorSpace;
    roughnessTex.colorSpace = NoColorSpace;

    if (options.signal?.aborted) {
      disposeTextures(newTextures);
      loadedTextures = [];
      return aborted();
    }

    const materials = findSkinMaterials(options.humanoid);
    if (materials.length === 0) {
      disposeTextures(newTextures);
      loadedTextures = [];
      return stamp({ tier, stem, status: "no_skin_material" }) as unknown as UpgradeHumanoidSkinToHighTierResult;
    }

    const oldTextures = new Set<Texture>();
    for (const material of materials) {
      for (const old of [material.map, material.normalMap, material.roughnessMap]) {
        if (old && !newTextures.includes(old)) {
          oldTextures.add(old);
        }
      }
      material.map = albedoTex;
      material.normalMap = normalTex;
      material.roughnessMap = roughnessTex;
      // A body detail-level swap leaves these three maps alone (see lod-swap).
      material.userData["openClinXrSkinHigh"] = true;
      const tuning = manifest.materialTuning;
      if (tuning) {
        if (typeof tuning.roughness === "number") {
          material.roughness = tuning.roughness;
        }
        if (typeof tuning.normalScale === "number") {
          material.normalScale.set(tuning.normalScale, tuning.normalScale);
        }
        if (typeof tuning.envMapIntensity === "number") {
          material.envMapIntensity = tuning.envMapIntensity;
        }
      }
      material.needsUpdate = true;
    }
    applied = true;
    disposeTextures(oldTextures);

    const loadMs = Math.round(nowMs() - startMs);
    const upgraded = stamp({
      tier: "high",
      stem,
      resolution: manifest.resolution,
      appliedMaterials: materials.length,
      loadMs,
      status: "upgraded",
    });
    return upgraded as unknown as UpgradeHumanoidSkinToHighTierResult;
  } catch {
    if (!applied) {
      disposeTextures(loadedTextures);
      loadedTextures = [];
    }
    return options.signal?.aborted ? aborted() : unavailable();
  }
}
