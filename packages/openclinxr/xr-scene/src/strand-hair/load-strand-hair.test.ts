import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { describe, expect, it } from "vitest";
import { resolveFibreMaterialFromPigment, selectSeededPigment } from "./fibre-material.js";
import { requestedHairShading } from "./hair-shading-request.js";
import { bundleHairAttachmentFromIndex } from "./load-bundle-strand-hair.js";
import { caseHairPigmentForActor, hostDrawsStrandHair } from "./load-strand-hair.js";

const gpu = () => "ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Max)";
const serverGpu = () => "NVIDIA GeForce RTX 4090/PCIe/SSE2";

describe("hostDrawsStrandHair", () => {
  it("draws strands on any host with a hardware GPU, XR streaming servers included", () => {
    expect(hostDrawsStrandHair("", gpu)).toBe(true);
    expect(hostDrawsStrandHair("", serverGpu)).toBe(true);
  });
  it("keeps card hair on a software renderer or without WebGL2", () => {
    expect(hostDrawsStrandHair("", () => "Google SwiftShader")).toBe(false);
    expect(hostDrawsStrandHair("", () => "")).toBe(false);
  });
  it("obeys the URL on any host", () => {
    expect(hostDrawsStrandHair("?hair=strand", () => "")).toBe(true);
    expect(hostDrawsStrandHair("?hair=cards", gpu)).toBe(false);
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
