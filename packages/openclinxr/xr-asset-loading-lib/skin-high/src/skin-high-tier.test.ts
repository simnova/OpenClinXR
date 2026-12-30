import {
  BoxGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
} from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { upgradeHumanoidSkinToHighTier } from "@xr-asset-loading-lib/skin-high";

const ASSET_PATH = "/generated-humanoids/mpfb-ob-patient-aisha.glb";
const STEM = "mpfb-ob-patient-aisha";

function makeManifest(overrides: Record<string, unknown> = {}) {
  return {
    schema: "openclinxr.skin-high.v1",
    stem: STEM,
    resolution: 4096,
    textures: {
      albedo: "albedo.webp",
      normal: "normal.webp",
      roughness: "roughness.webp",
    },
    materialTuning: { roughness: 0.62, normalScale: 0.85, envMapIntensity: 0.7 },
    ...overrides,
  };
}

function fetchOk(manifest: unknown = makeManifest()) {
  return vi.fn(async (url: string) => ({
    ok: true,
    status: 200,
    json: async () =>
      typeof url === "string" && url.endsWith("/index.json") ? { stems: [STEM] } : manifest,
  })) as unknown as typeof fetch;
}

/** Index lists STEM as available; every other URL gets `manifestResponse`. */
function fetchWithManifestResponse(manifestResponse: unknown) {
  return vi.fn(async (url: string) => {
    if (typeof url === "string" && url.endsWith("/index.json")) {
      return { ok: true, status: 200, json: async () => ({ stems: [STEM] }) };
    }
    return manifestResponse;
  }) as unknown as typeof fetch;
}

function spyDispose(texture: Texture) {
  return vi.spyOn(texture, "dispose");
}

function makeHumanoid(material: MeshStandardMaterial | MeshPhysicalMaterial) {
  const humanoid = new Group();
  const mesh = new Mesh(new BoxGeometry(0.1, 0.1, 0.1), material);
  humanoid.add(mesh);
  return humanoid;
}

function makeSkinMaterialWithOldMaps(name = "mpfb_skin_ob_patient_aisha_v1") {
  const oldAlbedo = new Texture();
  const oldNormal = new Texture();
  const oldRoughness = new Texture();
  const material = new MeshStandardMaterial({
    name,
    map: oldAlbedo,
    normalMap: oldNormal,
    roughnessMap: oldRoughness,
    roughness: 0.9,
  });
  return {
    material,
    oldAlbedo,
    oldNormal,
    oldRoughness,
    oldAlbedoDispose: spyDispose(oldAlbedo),
    oldNormalDispose: spyDispose(oldNormal),
    oldRoughnessDispose: spyDispose(oldRoughness),
  };
}

function trackingLoadTexture(created: Texture[]) {
  return vi.fn(async (url: string) => {
    const texture = new Texture();
    texture.name = url;
    vi.spyOn(texture, "dispose");
    created.push(texture);
    return texture;
  });
}

function skinTierStamp(humanoid: Group): Record<string, unknown> {
  return (humanoid.userData as Record<string, unknown>)["openClinXrSkinTier"] as Record<
    string,
    unknown
  >;
}

function windowSkinTier(): Record<string, Record<string, unknown>> {
  return (window as unknown as { __openClinXrSkinTier: Record<string, Record<string, unknown>> })
    .__openClinXrSkinTier;
}

describe("skin tier resolution through upgradeHumanoidSkinToHighTier", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The tier the upgrade resolves from the page search/UA globals, read back
  // off its result (standard skips; high reaches the failing fetch).
  async function tierViaUpgrade(search: string, userAgent: string) {
    vi.stubGlobal("window", { location: { search } } as never);
    vi.stubGlobal("navigator", { userAgent } as never);
    const { material } = makeSkinMaterialWithOldMaps();
    const result = await upgradeHumanoidSkinToHighTier({
      humanoid: makeHumanoid(material),
      assetPath: ASSET_PATH,
      fetchImpl: (async () => ({ ok: false, status: 404, json: async () => ({}) })) as unknown as typeof fetch,
    });
    return result.tier;
  }

  it("returns standard for OculusBrowser", async () => {
    expect(await tierViaUpgrade("", "Mozilla/5.0 OculusBrowser/...")).toBe("standard");
  });

  it("returns high for a desktop Chrome UA", async () => {
    expect(
      await tierViaUpgrade(
        "",
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0 Safari/537.36",
      ),
    ).toBe("high");
  });

  it.each(["standard", "quest", "2k", "STANDARD", "Quest", "2K"])(
    "returns standard for ?skinTier=%s",
    async (value) => {
      expect(await tierViaUpgrade(`?skinTier=${value}`, "Chrome")).toBe("standard");
    },
  );

  it.each(["high", "4k", "HIGH", "4K"])("returns high for ?skinTier=%s", async (value) => {
    expect(await tierViaUpgrade(`?skinTier=${value}`, "Chrome")).toBe("high");
  });

  it("lets an explicit override beat the OculusBrowser UA in both directions", async () => {
    expect(await tierViaUpgrade("?skinTier=high", "Mozilla OculusBrowser/1")).toBe("high");
    expect(await tierViaUpgrade("?skinTier=standard", "Mozilla Chrome/130")).toBe("standard");
  });

  it("matches loosen param names case-insensitively and falls through on unknown values", async () => {
    expect(await tierViaUpgrade("?SKINTIER=4k", "Chrome")).toBe("high");
    expect(await tierViaUpgrade("?skinTier=bogus", "OculusBrowser")).toBe("standard");
    expect(await tierViaUpgrade("?skinTier=bogus", "Chrome")).toBe("high");
  });

  it("reads the default search from window.location", async () => {
    expect(await tierViaUpgrade("?skinTier=2k", "Chrome")).toBe("standard");
  });
});

describe("skinHighStemFromAssetPath through upgradeHumanoidSkinToHighTier", () => {
  // The stem off the standard-tier result (which never fetches).
  async function stemViaUpgrade(assetPath: string) {
    const result = await upgradeHumanoidSkinToHighTier({
      humanoid: makeHumanoid(new MeshStandardMaterial()),
      assetPath,
      tier: "standard",
    });
    return result.stem;
  }

  it("gives a person's motion-bind file the skin of that person", async () => {
    expect(await stemViaUpgrade("/xr-assets/humanoids/candidates/mpfb-peds-parent-aisha.motion-bind.glb")).toBe(
      "mpfb-peds-parent-aisha",
    );
  });

  it("extracts the stem from a valid mpfb path", async () => {
    expect(await stemViaUpgrade(ASSET_PATH)).toBe(STEM);
    expect(await stemViaUpgrade("/generated-humanoids/MPFB-Other-Patient.glb")).toBe(
      "MPFB-Other-Patient",
    );
  });

  it("strips query strings and hashes before matching", async () => {
    expect(await stemViaUpgrade(`${ASSET_PATH}?v=3`)).toBe(STEM);
    expect(await stemViaUpgrade(`${ASSET_PATH}#fragment`)).toBe(STEM);
    expect(await stemViaUpgrade(`${ASSET_PATH}?v=3#fragment`)).toBe(STEM);
  });

  it("returns null for a non-mpfb path and non-GLB / wrong-directory paths", async () => {
    expect(await stemViaUpgrade("/generated-humanoids/anny-patient.glb")).toBeNull();
    expect(await stemViaUpgrade("/somewhere-else/mpfb-ob-patient-aisha.glb")).toBeNull();
    expect(await stemViaUpgrade("/generated-humanoids/mpfb-ob-patient-aisha.gltf")).toBeNull();
    expect(await stemViaUpgrade("/xr-assets/humanoids/candidates/mpfb-library-body.glb")).toBeNull();
    expect(await stemViaUpgrade("")).toBeNull();
  });
});

describe("skin material collection through upgradeHumanoidSkinToHighTier", () => {
  it("collects mpfb_skin and generic skin materials, deduped, across single and array slots", async () => {
    const skin = new MeshStandardMaterial({ name: "mpfb_skin_body", map: new Texture() });
    const genericSkin = new MeshPhysicalMaterial({ name: "face_skin_review", map: new Texture() });
    const hidden = new MeshStandardMaterial({ name: "openclinxr_hidden_skin_scaffold" });
    const clothing = new MeshStandardMaterial({ name: "shirt_cloth" });
    const basic = new MeshBasicMaterial({ name: "mpfb_skin_basic_should_not_match" });
    const humanoid = new Group();
    humanoid.add(new Mesh(new BoxGeometry(0.1, 0.1, 0.1), skin));
    humanoid.add(new Mesh(new BoxGeometry(0.1, 0.1, 0.1), [genericSkin, clothing]));
    humanoid.add(new Mesh(new BoxGeometry(0.1, 0.1, 0.1), hidden));
    humanoid.add(new Mesh(new BoxGeometry(0.1, 0.1, 0.1), skin));
    humanoid.add(new Mesh(new BoxGeometry(0.1, 0.1, 0.1), basic));

    const created: Texture[] = [];
    const result = await upgradeHumanoidSkinToHighTier({
      humanoid,
      assetPath: ASSET_PATH,
      tier: "high",
      fetchImpl: fetchOk(),
      loadTexture: trackingLoadTexture(created),
    });
    expect(result).toMatchObject({ status: "upgraded", appliedMaterials: 2 });
  });
});

describe("upgradeHumanoidSkinToHighTier", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { location: { search: "" } } as never);
    vi.stubGlobal("performance", { now: () => 100 } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("skips fetch entirely on the standard tier and stamps skipped", async () => {
    const { material } = makeSkinMaterialWithOldMaps();
    const humanoid = makeHumanoid(material);
    const fetchImpl = fetchOk();

    const result = await upgradeHumanoidSkinToHighTier({
      humanoid,
      assetPath: ASSET_PATH,
      actorId: "patient",
      tier: "standard",
      fetchImpl,
    });

    expect(result).toEqual({ status: "skipped", tier: "standard", stem: STEM });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(skinTierStamp(humanoid)).toEqual({ tier: "standard", stem: STEM, status: "skipped" });
    expect(windowSkinTier()["patient"]).toEqual({
      tier: "standard",
      stem: STEM,
      status: "skipped",
    });
  });

  it("skips when the asset path carries no mpfb stem, even on the high tier", async () => {
    const { material } = makeSkinMaterialWithOldMaps();
    const humanoid = makeHumanoid(material);
    const fetchImpl = fetchOk();

    const result = await upgradeHumanoidSkinToHighTier({
      humanoid,
      assetPath: "/generated-humanoids/anny-patient.glb",
      tier: "high",
      fetchImpl,
    });

    expect(result).toEqual({ status: "skipped", tier: "high", stem: null });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(skinTierStamp(humanoid)).toEqual({ tier: "high", stem: null, status: "skipped" });
    expect(windowSkinTier()["unknown"]).toEqual({ tier: "high", stem: null, status: "skipped" });
  });

  it("upgrades to 4K: texture config, old-map disposal, tuning, hook preservation, stamps", async () => {
    const fixture = makeSkinMaterialWithOldMaps();
    const { material } = fixture;
    const hook = vi.fn();
    material.onBeforeCompile = hook;
    const cacheKey = (): string => "hook-key";
    material.customProgramCacheKey = cacheKey;
    const humanoid = makeHumanoid(material);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const created: Texture[] = [];
    const loadTexture = trackingLoadTexture(created);
    const fetchImpl = fetchOk();

    const result = await upgradeHumanoidSkinToHighTier({
      humanoid,
      assetPath: ASSET_PATH,
      actorId: "patient",
      tier: "high",
      fetchImpl,
      loadTexture,
    });

    expect(fetchImpl).toHaveBeenCalledWith("/generated-humanoids/skin-high/index.json");
    expect(fetchImpl).toHaveBeenCalledWith(
      "/generated-humanoids/skin-high/mpfb-ob-patient-aisha/manifest.json",
    );
    expect(loadTexture).toHaveBeenCalledTimes(3);
    expect(created).toHaveLength(3);
    const [albedo, normal, roughness] = created as [Texture, Texture, Texture];
    expect(albedo.name).toContain("albedo.webp");
    for (const texture of created) {
      expect(texture.flipY).toBe(false);
      expect(texture.wrapS).toBe(RepeatWrapping);
      expect(texture.wrapT).toBe(RepeatWrapping);
      expect(texture.anisotropy).toBe(4);
      // needsUpdate is a setter-only accessor in three.js; version is its readback.
      expect(texture.version).toBeGreaterThan(0);
    }
    expect(albedo.colorSpace).toBe(SRGBColorSpace);
    expect(normal.colorSpace).toBe(NoColorSpace);
    expect(roughness.colorSpace).toBe(NoColorSpace);

    expect(material.map).toBe(albedo);
    expect(material.normalMap).toBe(normal);
    expect(material.roughnessMap).toBe(roughness);
    expect(material.roughness).toBe(0.62);
    expect(material.normalScale.x).toBe(0.85);
    expect(material.normalScale.y).toBe(0.85);
    expect(material.envMapIntensity).toBe(0.7);
    expect(material.version).toBeGreaterThan(0);

    expect(fixture.oldAlbedoDispose).toHaveBeenCalledTimes(1);
    expect(fixture.oldNormalDispose).toHaveBeenCalledTimes(1);
    expect(fixture.oldRoughnessDispose).toHaveBeenCalledTimes(1);
    for (const texture of created) {
      expect(texture.dispose).not.toHaveBeenCalled();
    }

    expect(material.onBeforeCompile).toBe(hook);
    expect(material.customProgramCacheKey).toBe(cacheKey);

    expect(result).toEqual({
      status: "upgraded",
      tier: "high",
      stem: STEM,
      resolution: 4096,
      appliedMaterials: 1,
      loadMs: 0,
    });
    expect(skinTierStamp(humanoid)).toEqual(result);
    expect(windowSkinTier()["patient"]).toEqual(result);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("honours maxAnisotropy and leaves un-tuned fields untouched", async () => {
    const { material } = makeSkinMaterialWithOldMaps();
    material.envMapIntensity = 1.25;
    const humanoid = makeHumanoid(material);
    const created: Texture[] = [];

    const result = await upgradeHumanoidSkinToHighTier({
      humanoid,
      assetPath: ASSET_PATH,
      tier: "high",
      fetchImpl: fetchOk(makeManifest({ materialTuning: undefined })),
      loadTexture: trackingLoadTexture(created),
      maxAnisotropy: 16,
    });

    expect(result.status).toBe("upgraded");
    for (const texture of created) {
      expect(texture.anisotropy).toBe(16);
    }
    expect(material.roughness).toBe(0.9);
    expect(material.envMapIntensity).toBe(1.25);
  });

  it("disposes a shared old texture exactly once across skin materials", async () => {
    const sharedOld = new Texture();
    const sharedDispose = spyDispose(sharedOld);
    const first = new MeshStandardMaterial({ name: "mpfb_skin_one", map: sharedOld });
    const second = new MeshPhysicalMaterial({ name: "mpfb_skin_two", map: sharedOld });
    const humanoid = new Group();
    humanoid.add(new Mesh(new BoxGeometry(0.1, 0.1, 0.1), first));
    humanoid.add(new Mesh(new BoxGeometry(0.1, 0.1, 0.1), second));
    const created: Texture[] = [];

    const result = await upgradeHumanoidSkinToHighTier({
      humanoid,
      assetPath: ASSET_PATH,
      tier: "high",
      fetchImpl: fetchOk(),
      loadTexture: trackingLoadTexture(created),
    });

    expect(result).toMatchObject({ status: "upgraded", appliedMaterials: 2 });
    expect(sharedDispose).toHaveBeenCalledTimes(1);
    expect(first.map).toBe(created[0]);
    expect(second.map).toBe(created[0]);
  });

  it("passes absolute manifest texture paths through unresolved", async () => {
    const { material } = makeSkinMaterialWithOldMaps();
    const humanoid = makeHumanoid(material);
    const created: Texture[] = [];
    const loadTexture = trackingLoadTexture(created);
    const manifest = makeManifest({
      textures: {
        albedo: "https://cdn.example.test/skin/albedo.webp",
        normal: "/generated-humanoids/skin-high/x/normal.webp",
        roughness: "roughness.webp",
      },
    });

    const result = await upgradeHumanoidSkinToHighTier({
      humanoid,
      assetPath: ASSET_PATH,
      tier: "high",
      fetchImpl: fetchOk(manifest),
      loadTexture,
    });

    expect(result.status).toBe("upgraded");
    expect(loadTexture).toHaveBeenCalledWith("https://cdn.example.test/skin/albedo.webp");
    expect(loadTexture).toHaveBeenCalledWith("/generated-humanoids/skin-high/x/normal.webp");
    expect(loadTexture).toHaveBeenCalledWith(
      "/generated-humanoids/skin-high/mpfb-ob-patient-aisha/roughness.webp",
    );
  });

  it("handles a 404 manifest silently and keeps the embedded 2K maps", async () => {
    const fixture = makeSkinMaterialWithOldMaps();
    const humanoid = makeHumanoid(fixture.material);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const loadTexture = trackingLoadTexture([]);

    const result = await upgradeHumanoidSkinToHighTier({
      humanoid,
      assetPath: ASSET_PATH,
      actorId: "patient",
      tier: "high",
      fetchImpl: fetchWithManifestResponse({
        ok: false,
        status: 404,
        json: async () => {
          throw new Error("no manifest body");
        },
      }),
      loadTexture,
    });

    expect(result).toEqual({ status: "unavailable", tier: "high", stem: STEM });
    expect(loadTexture).not.toHaveBeenCalled();
    expect(fixture.material.map).toBe(fixture.oldAlbedo);
    expect(fixture.oldAlbedoDispose).not.toHaveBeenCalled();
    expect(skinTierStamp(humanoid)).toEqual({ tier: "high", stem: STEM, status: "unavailable" });
    expect(windowSkinTier()["patient"]).toEqual({
      tier: "high",
      stem: STEM,
      status: "unavailable",
    });
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty index", { stems: [] as string[] }],
    ["an index omitting the stem", { stems: ["mpfb-other-patient"] }],
  ])(
    "returns unavailable without fetching the manifest or textures when %s",
    async (_label, index) => {
      const fixture = makeSkinMaterialWithOldMaps();
      const humanoid = makeHumanoid(fixture.material);
      const loadTexture = trackingLoadTexture([]);
      const fetchImpl = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => index,
      })) as unknown as typeof fetch;

      const result = await upgradeHumanoidSkinToHighTier({
        humanoid,
        assetPath: ASSET_PATH,
        actorId: "patient",
        tier: "high",
        fetchImpl,
        loadTexture,
      });

      expect(result).toEqual({ status: "unavailable", tier: "high", stem: STEM });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(fetchImpl).toHaveBeenCalledWith("/generated-humanoids/skin-high/index.json");
      expect(loadTexture).not.toHaveBeenCalled();
      expect(fixture.material.map).toBe(fixture.oldAlbedo);
      expect(skinTierStamp(humanoid)).toEqual({ tier: "high", stem: STEM, status: "unavailable" });
      expect(windowSkinTier()["patient"]).toEqual({
        tier: "high",
        stem: STEM,
        status: "unavailable",
      });
    },
  );

  it("returns unavailable without fetching the manifest when index.json is non-ok", async () => {
    const fixture = makeSkinMaterialWithOldMaps();
    const humanoid = makeHumanoid(fixture.material);
    const loadTexture = trackingLoadTexture([]);
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 404,
      json: async () => {
        throw new Error("no index body");
      },
    })) as unknown as typeof fetch;

    const result = await upgradeHumanoidSkinToHighTier({
      humanoid,
      assetPath: ASSET_PATH,
      actorId: "patient",
      tier: "high",
      fetchImpl,
      loadTexture,
    });

    expect(result).toEqual({ status: "unavailable", tier: "high", stem: STEM });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith("/generated-humanoids/skin-high/index.json");
    expect(loadTexture).not.toHaveBeenCalled();
    expect(fixture.material.map).toBe(fixture.oldAlbedo);
    expect(skinTierStamp(humanoid)).toEqual({ tier: "high", stem: STEM, status: "unavailable" });
  });

  it.each([
    ["invalid JSON", { ok: true, status: 200, json: async () => { throw new Error("bad json"); } }],
    ["wrong schema", { ok: true, status: 200, json: async () => makeManifest({ schema: "other.v1" }) }],
    ["missing textures", { ok: true, status: 200, json: async () => makeManifest({ textures: undefined }) }],
  ])("returns unavailable silently on %s", async (_label, response) => {
    const fixture = makeSkinMaterialWithOldMaps();
    const humanoid = makeHumanoid(fixture.material);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await upgradeHumanoidSkinToHighTier({
      humanoid,
      assetPath: ASSET_PATH,
      tier: "high",
      fetchImpl: fetchWithManifestResponse(response),
      loadTexture: trackingLoadTexture([]),
    });

    expect(result).toEqual({ status: "unavailable", tier: "high", stem: STEM });
    expect(fixture.material.map).toBe(fixture.oldAlbedo);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("returns unavailable when fetch itself is unavailable", async () => {
    const { material } = makeSkinMaterialWithOldMaps();
    const humanoid = makeHumanoid(material);
    vi.stubGlobal("fetch", undefined);

    const result = await upgradeHumanoidSkinToHighTier({
      humanoid,
      assetPath: ASSET_PATH,
      tier: "high",
    });

    expect(result).toEqual({ status: "unavailable", tier: "high", stem: STEM });
  });

  it("cleans up partially loaded textures silently when one load fails", async () => {
    const fixture = makeSkinMaterialWithOldMaps();
    const humanoid = makeHumanoid(fixture.material);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const created: Texture[] = [];
    const loadTexture = vi.fn(async (url: string) => {
      if (url.includes("normal.webp")) {
        throw new Error("decode failed");
      }
      const texture = new Texture();
      vi.spyOn(texture, "dispose");
      created.push(texture);
      return texture;
    });

    const result = await upgradeHumanoidSkinToHighTier({
      humanoid,
      assetPath: ASSET_PATH,
      tier: "high",
      fetchImpl: fetchOk(),
      loadTexture,
    });

    expect(result).toEqual({ status: "unavailable", tier: "high", stem: STEM });
    expect(created).toHaveLength(2);
    for (const texture of created) {
      expect(texture.dispose).toHaveBeenCalledTimes(1);
    }
    expect(fixture.material.map).toBe(fixture.oldAlbedo);
    expect(fixture.material.normalMap).toBe(fixture.oldNormal);
    expect(fixture.oldAlbedoDispose).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("disposes the new textures and leaves materials untouched when aborted mid-load", async () => {
    const fixture = makeSkinMaterialWithOldMaps();
    const humanoid = makeHumanoid(fixture.material);
    const controller = new AbortController();
    const created: Texture[] = [];
    const loadTexture = vi.fn(async () => {
      const texture = new Texture();
      vi.spyOn(texture, "dispose");
      created.push(texture);
      controller.abort();
      return texture;
    });

    const result = await upgradeHumanoidSkinToHighTier({
      humanoid,
      assetPath: ASSET_PATH,
      tier: "high",
      signal: controller.signal,
      fetchImpl: fetchOk(),
      loadTexture,
    });

    expect(result).toEqual({ status: "aborted", tier: "high", stem: STEM });
    expect(created).toHaveLength(3);
    for (const texture of created) {
      expect(texture.dispose).toHaveBeenCalledTimes(1);
    }
    expect(fixture.material.map).toBe(fixture.oldAlbedo);
    expect(fixture.oldAlbedoDispose).not.toHaveBeenCalled();
    expect(fixture.oldNormalDispose).not.toHaveBeenCalled();
    expect(fixture.oldRoughnessDispose).not.toHaveBeenCalled();
  });

  it("returns aborted cleanly for an already-aborted signal", async () => {
    const fixture = makeSkinMaterialWithOldMaps();
    const humanoid = makeHumanoid(fixture.material);
    const controller = new AbortController();
    controller.abort();

    const result = await upgradeHumanoidSkinToHighTier({
      humanoid,
      assetPath: ASSET_PATH,
      tier: "high",
      signal: controller.signal,
      fetchImpl: fetchOk(),
      loadTexture: trackingLoadTexture([]),
    });

    expect(result).toEqual({ status: "aborted", tier: "high", stem: STEM });
    expect(fixture.material.map).toBe(fixture.oldAlbedo);
  });

  it("reports no_skin_material, disposes new textures, and stamps it", async () => {
    const clothing = new MeshStandardMaterial({ name: "shirt_cloth" });
    const humanoid = makeHumanoid(clothing);
    const created: Texture[] = [];

    const result = await upgradeHumanoidSkinToHighTier({
      humanoid,
      assetPath: ASSET_PATH,
      actorId: "patient",
      tier: "high",
      fetchImpl: fetchOk(),
      loadTexture: trackingLoadTexture(created),
    });

    expect(result).toEqual({ status: "no_skin_material", tier: "high", stem: STEM });
    expect(skinTierStamp(humanoid)).toEqual({
      tier: "high",
      stem: STEM,
      status: "no_skin_material",
    });
    expect(windowSkinTier()["patient"]).toEqual({
      tier: "high",
      stem: STEM,
      status: "no_skin_material",
    });
    for (const texture of created) {
      expect(texture.dispose).toHaveBeenCalledTimes(1);
    }
    expect(clothing.map).toBeNull();
  });

  it("defaults the tier from window.location.search when none is passed", async () => {
    vi.stubGlobal("window", { location: { search: "?skinTier=standard" } } as never);
    const { material } = makeSkinMaterialWithOldMaps();
    const humanoid = makeHumanoid(material);
    const fetchImpl = fetchOk();

    const result = await upgradeHumanoidSkinToHighTier({
      humanoid,
      assetPath: ASSET_PATH,
      fetchImpl,
    });

    expect(result).toEqual({ status: "skipped", tier: "standard", stem: STEM });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("a person built from a case", () => {
  const PACK = "http://api.test/scenarios/c1/built-bundle/skin/a0/manifest.json";

  it.each([
    ["", ""],
    ["?preview=faculty", "?preview=faculty"],
  ])("loads their own pack beside its manifest%s, without the shipped index", async (query, kept) => {
    const { material } = makeSkinMaterialWithOldMaps();
    const created: Texture[] = [];
    const loadTexture = trackingLoadTexture(created);
    const fetchImpl = fetchOk();
    const result = await upgradeHumanoidSkinToHighTier({
      humanoid: makeHumanoid(material),
      assetPath: "http://api.test/scenarios/c1/built-bundle/files/a0glb",
      actorId: "patient",
      packManifestUrl: `${PACK}${query}`,
      tier: "high",
      fetchImpl,
      loadTexture,
    });
    expect(result.status).toBe("upgraded");
    expect(vi.mocked(fetchImpl).mock.calls.map(([url]) => url)).toEqual([`${PACK}${query}`]);
    expect(vi.mocked(loadTexture).mock.calls.map(([url]) => url)).toEqual(
      ["albedo.webp", "normal.webp", "roughness.webp"].map((file) => `http://api.test/scenarios/c1/built-bundle/skin/a0/${file}${kept}`),
    );
    expect(material.userData["openClinXrSkinHigh"]).toBe(true);
  });

  it("keeps the 2K skin in the standalone Quest browser", async () => {
    const fetchImpl = fetchOk();
    const result = await upgradeHumanoidSkinToHighTier({
      humanoid: makeHumanoid(new MeshStandardMaterial()),
      assetPath: "a0glb",
      packManifestUrl: PACK,
      tier: "standard",
      fetchImpl,
    });
    expect(result.status).toBe("skipped");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
