import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { describe, expect, it } from "vitest";
import { resolveFibreMaterialFromPigment, selectSeededPigment } from "./fibre-material.js";
import { requestedHairShading } from "./hair-shading-request.js";
import { parseTransportAnchorParam, parseTransportCellParam, parseTransportReconstructionParam, parseTransportShiftParam } from "./hair-shading-request.js";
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


describe("requestedHairShading (A26 opt-in)", () => {
  it("exact advanced selects advanced; absent/invalid/legacy retains legacy", () => {
    expect(requestedHairShading("?hair=strand&hairShading=advanced")).toBe("advanced");
    expect(requestedHairShading("?hair=strand")).toBe("legacy");
    expect(requestedHairShading("?hair=strand&hairShading=legacy")).toBe("legacy");
    expect(requestedHairShading("?hair=strand&hairShading=Advanced")).toBe("legacy");
    expect(requestedHairShading("?hair=cards&hairShading=advanced")).toBe("advanced");
  });
});

describe("A36 transport grid QS params", () => {
  it("parses cell/shift in millimetres and refuses out-of-range values", () => {
    expect(parseTransportCellParam("")).toBeUndefined();
    expect(parseTransportCellParam("?hairTransportCellMm=5")).toBeCloseTo(0.005, 12);
    expect(parseTransportCellParam("?hairTransportCellMm=10")).toBeCloseTo(0.01, 12);
    expect(() => parseTransportCellParam("?hairTransportCellMm=0")).toThrow(/refusing/);
    expect(() => parseTransportCellParam("?hairTransportCellMm=abc")).toThrow(/refusing/);
    expect(parseTransportShiftParam("")).toBeUndefined();
    expect(parseTransportShiftParam("?hairTransportShiftMm=-5,0,-5")).toEqual([-0.005, 0, -0.005]);
    expect(() => parseTransportShiftParam("?hairTransportShiftMm=-5,0")).toThrow(/refusing/);
    expect(() => parseTransportShiftParam("?hairTransportShiftMm=99,0,0")).toThrow(/refusing/);
  });

  it("A37 parses hairTransportGrid modes + anchor and refuses unknowns", () => {
    expect(parseTransportReconstructionParam("")).toBeUndefined();
    expect(parseTransportReconstructionParam("?hairTransportGrid=phase8")).toBe("phase8");
    expect(parseTransportReconstructionParam("?hairTransportGrid=single10")).toBe("single10");
    expect(parseTransportReconstructionParam("?hairTransportGrid=single5")).toBe("single5");
    expect(parseTransportReconstructionParam("?hairTransportReconstruction=phase8")).toBe("phase8");
    expect(() => parseTransportReconstructionParam("?hairTransportGrid=phase9")).toThrow(/refusing/);
    expect(parseTransportAnchorParam("?hairTransportAnchorMm=-5,0,-10")).toEqual([-0.005, 0, -0.01]);
    expect(() => parseTransportAnchorParam("?hairTransportAnchorMm=-5,0")).toThrow(/refusing/);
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
