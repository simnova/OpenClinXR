import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveFibreMaterialFromPigment, selectSeededPigment } from "./fibre-material.js";
import { requestedHairShading } from "./hair-shading-request.js";
import { bundleHairAttachmentFromIndex } from "./load-bundle-strand-hair.js";
import { caseHairPigmentForActor, loadStrandHair } from "./load-strand-hair.js";

const gpu = () => "ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Max)";
const serverGpu = () => "NVIDIA GeForce RTX 4090/PCIe/SSE2";

describe("loadStrandHair indexUrl loopback guard (K2-4)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubBrowser(fetchMock: ReturnType<typeof vi.fn>): void {
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });
    vi.stubGlobal("location", { search: "?hair=strand", href: "http://127.0.0.1:5173/isolated-subject.html" });
    vi.stubGlobal("fetch", fetchMock);
  }

  const actor = (): never => ({ userData: {} }) as never;

  it("refuses a non-loopback absolute index URL without fetching it", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) }));
    stubBrowser(fetchMock);
    for (const indexUrl of [
      "https://evil.example/strand-hair.json",
      "http://localhost.evil.example/strand-hair.json",
      "http://127.0.0.1.evil.example/strand-hair.json",
      "//evil.example/strand-hair.json",
    ]) {
      const ok = await loadStrandHair(actor(), "a.glb", { indexUrl });
      expect(ok, indexUrl).toBe(false);
      expect(fetchMock, indexUrl).not.toHaveBeenCalled();
    }
  });

  it("accepts loopback absolute index URLs (127.0.0.1, localhost, [::1]) and relative ones", async () => {
    const seen: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      seen.push(url);
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => new TextEncoder().encode("{}").buffer,
      };
    });
    stubBrowser(fetchMock);
    for (const indexUrl of [
      "http://127.0.0.1:8797/capture/t/strand-hair.json",
      "http://localhost:8797/capture/t/strand-hair.json",
      "http://[::1]:8797/capture/t/strand-hair.json",
      "/generated-humanoids/strand-hair.json",
    ]) {
      seen.length = 0;
      const ok = await loadStrandHair(actor(), "a.glb", { indexUrl });
      // Empty index: no attachment -> false, but the fetch WAS attempted.
      expect(ok, indexUrl).toBe(false);
      expect(seen, indexUrl).toHaveLength(1);
    }
  });
});

describe("hostDrawsStrandHair (through loadStrandHair)", () => {
  // The host decision is read through the published loader: with an empty
  // strand index the load returns false either way, so a fetch attempt is
  // the observable "this host draws strands" signal. Fresh module per case
  // because the loader caches its host decision.
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function fetchAttempted(search: string, gpuName: string): Promise<boolean> {
    vi.resetModules();
    let fetched = false;
    vi.stubGlobal("document", {
      createElement: () => ({
        getContext: () => ({
          getExtension: (name: string) =>
            name === "WEBGL_debug_renderer_info" ? {} : { loseContext: () => undefined },
          getParameter: () => gpuName,
        }),
      }),
    });
    vi.stubGlobal("location", { search, href: "http://127.0.0.1:5173/isolated-subject.html" });
    vi.stubGlobal("fetch", vi.fn(async () => {
      fetched = true;
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode("{}").buffer };
    }));
    const fresh = await import("./load-strand-hair.js");
    const ok = await fresh.loadStrandHair({ userData: {} } as never, "a.glb");
    expect(ok).toBe(false);
    return fetched;
  }

  it("draws strands on any host with a hardware GPU, XR streaming servers included", async () => {
    expect(await fetchAttempted("", gpu())).toBe(true);
    expect(await fetchAttempted("", serverGpu())).toBe(true);
  });
  it("keeps card hair on a software renderer or without WebGL2", async () => {
    expect(await fetchAttempted("", "Google SwiftShader")).toBe(false);
    expect(await fetchAttempted("", "")).toBe(false);
  });
  it("obeys the URL on any host", async () => {
    expect(await fetchAttempted("?hair=strand", "")).toBe(true);
    expect(await fetchAttempted("?hair=cards", gpu())).toBe(false);
  });
});


describe("bundleHairAttachmentFromIndex (F4)", () => {
  // F4: the built bundle's hair index is a single-entry file beside the
  // person (not the shipped generated-humanoids index). The loader must take
  // that one entry and refuse anything else, never a shipped groom.
  const attachment = {
    file: "hair.cxrhair",
    color: "#cb9f7b",
    headBone: "head",
    headLocalToBone: Array(16).fill(0),
  };
  it("takes the single bundle entry regardless of its GLB key", () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ "someone_else.glb": attachment }));
    expect(bundleHairAttachmentFromIndex(bytes)).toEqual(attachment);
  });
  it("refuses an empty or multi-entry bundle index", () => {
    expect(() => bundleHairAttachmentFromIndex(new TextEncoder().encode("{}"))).toThrow(/bundle hair index/);
    expect(() =>
      bundleHairAttachmentFromIndex(new TextEncoder().encode(JSON.stringify({ a: attachment, b: attachment }))),
    ).toThrow(/bundle hair index/);
  });
});

describe("requestedHairShading (A26 opt-in)", () => {
  it("exact advanced selects advanced; absent/invalid/legacy retains legacy", () => {
    expect(requestedHairShading("?hair=strand&hairShading=advanced")).toBe("advanced");
    expect(requestedHairShading("?hair=strand")).toBe("legacy");
    expect(requestedHairShading("?hair=strand&hairShading=legacy")).toBe("legacy");
    expect(requestedHairShading("?hair=strand&hairShading=Advanced")).toBe("legacy");
    expect(requestedHairShading("?hair=cards&hairShading=advanced")).toBe("advanced");
  });
});

describe("caseHairPigmentForActor (A26 S3)", () => {
  const scenario = {
    actors: [
      { actorId: "patient_robert_hayes_v1", phenotype: { hair_color: "brown", hair_pigment: { model: "principled-melanin-v1", melanin: 0.65, melanin_redness: 0.35 } } },
      { actorId: "nurse_maria_alvarez_v1" },
    ],
  };
  it("resolves the matching actor record and returns undefined when absent", () => {
    expect(caseHairPigmentForActor(scenario, "patient_robert_hayes_v1")).toEqual({
      model: "principled-melanin-v1", melanin: 0.65, melanin_redness: 0.35,
    });
    expect(caseHairPigmentForActor(scenario, "nurse_maria_alvarez_v1")).toBeUndefined();
    expect(caseHairPigmentForActor(undefined, "x")).toBeUndefined();
  });
});


describe("ED case pigment end-to-end fixture (A26 G2, test choices only)", () => {
  it("both ED actors resolve distinct melanin materials from the case record on the same groom key", () => {
    const candidates = [
      { melanin: 0.35, melanin_redness: 0.6 },
      { melanin: 0.65, melanin_redness: 0.35 },
      { melanin: 0.85, melanin_redness: 0.15 },
      { melanin: 0.95, melanin_redness: 0.05 },
    ];
    const testPigment = (actorId: string) => selectSeededPigment({
      seed: `a26-test-fixture-${actorId}-2026-12-18`,
      note: "TEST CHOICE for A26 capture demonstration only — not a shipped ED identity",
      candidates,
    });
    const scenario = structuredClone(edChestPainScenario);
    for (const actor of scenario.actors ?? []) {
      if (actor.actorId === "patient_robert_hayes_v1" || actor.actorId === "nurse_maria_alvarez_v1") {
        actor.phenotype = { ...(actor.phenotype ?? {}), hair_pigment: testPigment(actor.actorId) };
      }
    }
    const robertPigment = caseHairPigmentForActor(scenario, "patient_robert_hayes_v1");
    const nursePigment = caseHairPigmentForActor(scenario, "nurse_maria_alvarez_v1");
    const robert = resolveFibreMaterialFromPigment({
      actorId: "patient_robert_hayes_v1", glbKey: "shared-test-groom.glb",
      pigment: robertPigment as never,
    });
    const nurse = resolveFibreMaterialFromPigment({
      actorId: "nurse_maria_alvarez_v1", glbKey: "shared-test-groom.glb",
      pigment: nursePigment as never,
    });
    expect(robert.materialHash).not.toBe(nurse.materialHash);
    expect(robert.pigment?.selection_note).toContain("TEST CHOICE");
    // Shipped fixture itself carries no hair_pigment (identities unchanged).
    expect(caseHairPigmentForActor(edChestPainScenario, "patient_robert_hayes_v1")).toBeUndefined();
    expect(caseHairPigmentForActor(edChestPainScenario, "nurse_maria_alvarez_v1")).toBeUndefined();
    // Seeded resolution reproduces identical records.
    const robertAgain = resolveFibreMaterialFromPigment({
      actorId: "patient_robert_hayes_v1", glbKey: "shared-test-groom.glb",
      pigment: caseHairPigmentForActor(scenario, "patient_robert_hayes_v1") as never,
    });
    expect(robertAgain.materialHash).toBe(robert.materialHash);
  });
});
