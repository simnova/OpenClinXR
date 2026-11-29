/** A portable room, approach, or native GLB tier. */
export type HumanoidLodTier = "room" | "approach" | "full";
type Artifact = { url: string; bytes: number; sha256: string };
type Tier = Artifact & { triangles: number; mode: string };
type Region = Artifact & { baseTier: "room" };

/** Parsed asset catalog with relative GLB and regional payload records. */
export type HumanoidLodCatalog = {
  schemaVersion: 1;
  source: { file: string; bytes: number; sha256: string };
  anatomyProfile: string | null;
  tiers: Record<HumanoidLodTier, Tier>;
  regions: Record<string, Region>;
  unavailableRegions: { name: string; fallbackTier: "full"; reason: string }[];
  roomSatisfiedRegions: string[];
  initialTier: "room";
  inspectionFallbackTier: "full";
};

const tierIds = ["room", "approach", "full"] as const;
const regionId = /^[a-z][a-z0-9-]{0,63}$/;
const hex = /^[a-f0-9]{64}$/;
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function digest(value: unknown): value is { bytes: number; sha256: string } {
  if (!object(value)) return false;
  const { bytes, sha256 } = value;
  return Number.isSafeInteger(bytes) && Number(bytes) > 0 && typeof sha256 === "string" && hex.test(sha256);
}
function artifact(value: unknown, expectedUrl: string): value is Artifact {
  return object(value) && value["url"] === expectedUrl && digest(value);
}

/** Validate a station catalog and its portable asset URLs before using it. */
export function parseHumanoidLodCatalog(data: unknown): HumanoidLodCatalog {
  if (!object(data)) throw new Error("Invalid humanoid LOD catalog");
  const { schemaVersion, initialTier, inspectionFallbackTier, anatomyProfile, source,
    tiers, regions, unavailableRegions, roomSatisfiedRegions } = data;
  if (schemaVersion !== 1 || initialTier !== "room" || inspectionFallbackTier !== "full" ||
    !(anatomyProfile === null || typeof anatomyProfile === "string") ||
    !object(source) || typeof source["file"] !== "string" || !digest(source) ||
    !object(tiers) || !object(regions) || !Array.isArray(unavailableRegions) || !Array.isArray(roomSatisfiedRegions)) {
    throw new Error("Invalid humanoid LOD catalog");
  }
  for (const id of tierIds) {
    const tier = tiers[id];
    if (!object(tier)) throw new Error("Invalid humanoid LOD tier " + id);
    const { mode, triangles } = tier;
    if (typeof mode !== "string" || !Number.isSafeInteger(triangles) ||
      Number(triangles) < 0 || !artifact(tier, "tiers/" + id + ".glb")) {
      throw new Error("Invalid humanoid LOD tier " + id);
    }
  }
  for (const [id, entry] of Object.entries(regions)) {
    if (!regionId.test(id) || !object(entry) || entry["baseTier"] !== "room" ||
      !artifact(entry, "regions/" + id + ".bin")) throw new Error("Invalid humanoid LOD region " + id);
  }
  const names = new Set(Object.keys(regions));
  for (const entry of roomSatisfiedRegions) {
    if (typeof entry !== "string" || !regionId.test(entry) || names.has(entry)) {
      throw new Error("Invalid room-satisfied humanoid LOD region");
    }
    names.add(entry);
  }
  for (const entry of unavailableRegions) {
    if (!object(entry)) throw new Error("Invalid unavailable humanoid LOD region");
    const { name, fallbackTier, reason } = entry;
    if (typeof name !== "string" || !regionId.test(name) || names.has(name) ||
      fallbackTier !== "full" || typeof reason !== "string") throw new Error("Invalid unavailable humanoid LOD region");
    names.add(name);
  }
  const full = tiers["full"];
  if (!digest(full) || full.sha256 !== source.sha256 || full.bytes !== source.bytes) {
    throw new Error("Full humanoid LOD tier does not match the declared source");
  }
  return data as HumanoidLodCatalog;
}

/** Fetch and validate the manifest without requesting the actor or its regions. */
export async function loadHumanoidLodCatalog(url: string | URL, options: { signal?: AbortSignal } = {}) {
  const response = await fetch(url, { signal: options.signal ?? null });
  if (!response.ok) throw new Error("Humanoid LOD catalog HTTP " + response.status);
  return { catalog: parseHumanoidLodCatalog(await response.json()), url: new URL(response.url) };
}

type Selection = { tier: HumanoidLodTier } | { region: string };

/** Resolve only the requested tier and optional regional URL, with native fallback. */
export function resolveHumanoidLodSelection(
  catalog: HumanoidLodCatalog,
  catalogUrl: string | URL,
  selection: Selection = { tier: catalog.initialTier },
) {
  const region = "region" in selection && Object.hasOwn(catalog.regions, selection.region)
    ? catalog.regions[selection.region] : undefined;
  const satisfiedByRoom = "region" in selection && catalog.roomSatisfiedRegions.includes(selection.region);
  const tier = "tier" in selection ? selection.tier
    : region?.baseTier ?? (satisfiedByRoom ? "room" : catalog.inspectionFallbackTier);
  const tierAsset = catalog.tiers[tier];
  return {
    tier,
    asset: { ...tierAsset, url: new URL(tierAsset.url, catalogUrl) },
    regional: region ? { ...region, url: new URL(region.url, catalogUrl) } : undefined,
    usedInspectionFallback: "region" in selection && !region && !satisfiedByRoom,
  };
}
