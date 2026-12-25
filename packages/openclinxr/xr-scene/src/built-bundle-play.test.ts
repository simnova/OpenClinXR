/**
 * F4 — client play resolution for a built bundle.
 *
 * Known-good: authored cases today play the shipped cast pool and shipped
 * rooms (bundleMismatch hides them) while dialogue reads the authored case.
 * F4: an approved case with a verified bundle plays ONLY that bundle —
 * person, LOD catalog, hair index/groom, room and bundle equipment — and a
 * refused bundle never falls back to a shipped stand-in for learners.
 */
import { Group } from "three";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  builtBundleGlbUrlForActor,
  LEARNER_REFUSAL_MESSAGE,
  paintRefusedScreen,
  resolveBuiltBundlePlay,
  synthesizeLearnerBundleFromBuiltBundle,
  type BuiltBundleManifestBody,
} from "./built-bundle-play.js";
import { createExplicitLearnerCaseContext } from "./explicit-learner-case.js";
import { builtBundlePlay } from "./index.js";

const API = "http://127.0.0.1:3100";
const CASE_ID = "f4_built_case_v1";

const manifest: BuiltBundleManifestBody = {
  play: "built",
  bundleIdentity: "a".repeat(64),
  version: 1,
  actors: [
    {
      actorId: "patient_f4_v1",
      role: "patient",
      glb: `/scenarios/${CASE_ID}/built-bundle/files/a0glb`,
      lodCatalog: `/scenarios/${CASE_ID}/built-bundle/lod/a0/manifest.json`,
      hairIndex: `/scenarios/${CASE_ID}/built-bundle/files/a0hairindex`,
      hairGroom: `/scenarios/${CASE_ID}/built-bundle/files/a0hair`,
      sha256: { glb: "b".repeat(64) },
    },
  ],
  room: {
    glb: `/scenarios/${CASE_ID}/built-bundle/files/roomglb`,
    rig: `/scenarios/${CASE_ID}/built-bundle/files/roomrig`,
  },
  equipment: [{ equipmentId: "ecg_cart_equipment", glb: `/scenarios/${CASE_ID}/built-bundle/files/e0glb` }],
};

describe("resolveBuiltBundlePlay (F4)", () => {
  it("plays a verified built bundle and maps the patient to its own GLB, never a shipped cast file", () => {
    const play = resolveBuiltBundlePlay(manifest, { apiBaseUrl: API, caseId: CASE_ID });
    expect(play.kind).toBe("built");
    if (play.kind !== "built") throw new Error("unreachable");
    expect(builtBundleGlbUrlForActor(play, "patient_f4_v1")).toBe(`${API}/scenarios/${CASE_ID}/built-bundle/files/a0glb`);
    expect(builtBundleGlbUrlForActor(play, "someone_else")).toBeUndefined();
    expect(JSON.stringify(play)).not.toContain("generated-humanoids");
    expect(JSON.stringify(play)).not.toContain("mpfb-");
  });

  it("refuses a learner when the bundle is refused, with the plain message and no stand-in", () => {
    const play = resolveBuiltBundlePlay(
      { play: "refused", reason: "missing_bundle", error: "This case has no built patient and room yet. Build the patient and room, then it can be played." },
      { apiBaseUrl: API, caseId: CASE_ID },
    );
    expect(play.kind).toBe("refused");
    if (play.kind !== "refused") throw new Error("unreachable");
    expect(play.message).toContain("Build the patient and room");
  });

  it("a learner 409 refusal body keeps its plain words and reason", () => {
    const play = resolveBuiltBundlePlay(
      { error: "A built file for this case is damaged or missing. Build the patient and room again.", reason: "damaged_bundle" },
      { apiBaseUrl: API, caseId: CASE_ID },
    );
    expect(play).toEqual({
      kind: "refused",
      reason: "damaged_bundle",
      message: "A built file for this case is damaged or missing. Build the patient and room again.",
    });
  });

  it("a shipped case stays shipped (no built-bundle urls invented)", () => {
    const play = resolveBuiltBundlePlay({ play: "shipped" }, { apiBaseUrl: API, caseId: "ed_chest_pain_priority_v1" });
    expect(play.kind).toBe("shipped");
  });

  it("synthesizes a learner runtime bundle whose people, room and equipment all point at bundle slots", () => {
    const play = resolveBuiltBundlePlay(manifest, { apiBaseUrl: API, caseId: CASE_ID });
    if (play.kind !== "built") throw new Error("unreachable");
    const bundle = synthesizeLearnerBundleFromBuiltBundle(play, {
      scenarioId: CASE_ID,
      version: 1,
      environmentId: "ob_triage_room_v1",
      stationId: "station_f4",
    });
    expect(bundle.scenarioId).toBe(CASE_ID);
    expect(bundle.actors).toHaveLength(1);
    expect(bundle.actors[0]?.actorId).toBe("patient_f4_v1");
    expect(bundle.actors[0]?.model.blob.url).toBe(`${API}/scenarios/${CASE_ID}/built-bundle/files/a0glb`);
    expect(bundle.actors[0]?.model.provenanceRefs).toContain(`built-bundle-lod:${API}/scenarios/${CASE_ID}/built-bundle/lod/a0/manifest.json`);
    expect(bundle.actors[0]?.model.provenanceRefs).toContain(`built-bundle-hair-index:${API}/scenarios/${CASE_ID}/built-bundle/files/a0hairindex`);
    expect(bundle.actors[0]?.model.provenanceRefs).toContain(`built-bundle-hair-groom:${API}/scenarios/${CASE_ID}/built-bundle/files/a0hair`);
    expect(bundle.environment.blob.url).toBe(`${API}/scenarios/${CASE_ID}/built-bundle/files/roomglb`);
    expect(bundle.equipment.map((row) => row.equipmentId)).toEqual(["ecg_cart_equipment"]);
    expect(bundle.equipment[0]?.model.blob.url).toBe(`${API}/scenarios/${CASE_ID}/built-bundle/files/e0glb`);
    expect(JSON.stringify(bundle)).not.toContain("generated-humanoids");
    expect(JSON.stringify(bundle)).not.toContain("/xr-assets/environment/");
    expect(JSON.stringify(bundle)).not.toContain("/xr-assets/medical-equipment/");
  });
});

describe("explicit case context with a built bundle playing (F4)", () => {
  it("an authored case playing its built bundle is not a bundle mismatch (no placeholder note)", async () => {
    const ctx = createExplicitLearnerCaseContext({
      requestedScenarioId: () => CASE_ID,
      explicitScenarioId: () => CASE_ID,
      runtimeContext: () => null,
      isBundleMismatch: () => false,
      isBuiltBundlePlaying: () => true,
    });
    const authored = {
      scenarioId: CASE_ID,
      version: 1,
      status: "approved",
      title: "F4 built case",
      actors: [{ actorId: "patient_f4_v1", role: "patient", displayName: "F4 Patient", openingUtterance: "I feel unwell today." }],
      requiredTraceTags: ["encounter_opening"],
    };
    const fetchFn = (async () =>
      ({ ok: true, status: 200, json: async () => ({ scenario: authored }) }) as Response) as typeof fetch;
    await ctx.resolve(API, fetchFn);
    expect(ctx.bundleMismatch()).toBe(false);
    expect(ctx.stationContext().bundlePlaceholderNote).toBeUndefined();
  });
});

type FakeEl = {
  textContent: string;
  innerHTML: string;
  hidden: boolean;
  disabled: boolean;
  style: { display: string };
};

function fakeDocument() {
  const els = new Map<string, FakeEl>();
  const selectors = [
    "header h1", "#explicit-case-message", "#dialogue-line", "#station-canvas", ".stage",
    ".ehr-panel", ".dialogue-panel", ".trace-panel", ".exam-flow-panel", ".timer-row",
    "#trace-actions", "#patient-note-text", "#enter-xr-button", "#station-clock", "#room-placeholder-note", "header .subtle",
  ];
  for (const sel of selectors) els.set(sel, { textContent: "", innerHTML: sel === "#trace-actions" ? "<button>Opening</button>" : "", hidden: false, disabled: false, style: { display: "" } });
  els.get("#station-clock")!.textContent = "00:00";
  const doc = {
    querySelector: (sel: string) => els.get(sel) ?? null,
    querySelectorAll: (sel: string) => [...els.values()].filter((_, i) => selectors[i] === sel),
  };
  // Per-selector single-element mapping for the selectors paint uses in groups.
  const grouped = new Map<string, FakeEl[]>();
  for (const sel of selectors) grouped.set(sel, [els.get(sel)!]);
  const documentRef = {
    querySelector: (sel: string) => els.get(sel) ?? null,
    querySelectorAll: (sel: string) =>
      sel.split(",").map((part) => part.trim()).flatMap((part) => grouped.get(part) ?? []),
  } as unknown as Document;
  void doc;
  return { documentRef, els };
}

function initDeps(overrides: Record<string, unknown> = {}) {
  const used: unknown[] = [];
  const deps = {
    apiBaseUrl: API,
    scenarioId: CASE_ID,
    facultyPreview: false,
    authored: () => true,
    title: () => "F4 built case",
    scenario: () => ({ environment: { environmentId: "ob_triage_room_v1", name: "OB triage" } }),
    view: () => ({
      title: "startup title", chiefConcern: "concern", initialVitals: "vitals", interruption: "",
      stageAriaLabel: "stage", canvasAriaLabel: "canvas",
    }),
    initialDialogueText: () => "I feel unwell today.",
    stationId: () => "station_f4",
    useBundle: (bundle: unknown) => {
      used.push(bundle);
    },
    recordPhase: () => undefined,
    fetchFn: (async () => ({ ok: true, status: 200, json: async () => manifest }) as Response) as typeof fetch,
    ...overrides,
  };
  return { deps, used };
}

describe("P1 refused screen (learner) and the single xr-scene entry", () => {
  beforeEach(async () => {
    const { deps } = initDeps({ authored: () => false });
    await builtBundlePlay.initialize(deps as never);
  });

  it("the root entry is one object carrying the built-bundle behaviour", () => {
    expect(typeof builtBundlePlay.initialize).toBe("function");
    expect(typeof builtBundlePlay.castPath).toBe("function");
    expect(typeof builtBundlePlay.isPlaying).toBe("function");
    expect(typeof builtBundlePlay.isRefusedForLearner).toBe("function");
    expect(builtBundlePlay.isRefusedForLearner()).toBe(false);
  });

  it("learner refused screen: title + generic message only, clock/trace/note/Enter VR/stage hidden, no trace buttons", () => {
    const { documentRef, els } = fakeDocument();
    paintRefusedScreen(documentRef, { title: "F4 built case", message: "precise damaged words", learner: true });
    expect(els.get("header h1")!.textContent).toBe("F4 built case");
    expect(els.get("#explicit-case-message")!.textContent).toBe(LEARNER_REFUSAL_MESSAGE);
    expect(els.get("#explicit-case-message")!.textContent).not.toContain("damaged");
    expect(els.get("#station-canvas")!.hidden).toBe(true);
    expect(els.get(".stage")!.hidden).toBe(true);
    expect(els.get("#trace-actions")!.innerHTML).toBe("");
    expect(els.get(".trace-panel")!.hidden).toBe(true);
    expect(els.get("#patient-note-text")!.hidden).toBe(true);
    expect(els.get("#enter-xr-button")!.hidden).toBe(true);
    expect(els.get("#enter-xr-button")!.disabled).toBe(true);
    expect(els.get(".timer-row")!.hidden).toBe(true);
    expect(els.get(".timer-row")!.style.display).toBe("none");
    expect(els.get(".stage")!.style.display).toBe("none");
    expect(els.get("#room-placeholder-note")!.hidden).toBe(true);
    expect(els.get("#station-clock")!.textContent).toBe("00:00");
  });

  it("faculty refused screen keeps the room and shows the precise message", () => {
    const { documentRef, els } = fakeDocument();
    paintRefusedScreen(documentRef, { title: "F4 built case", message: "A built file is damaged. Build the patient and room again.", learner: false });
    expect(els.get("#explicit-case-message")!.textContent).toContain("damaged");
    expect(els.get("#station-canvas")!.hidden).toBe(false);
    expect(els.get(".stage")!.hidden).toBe(false);
  });

  it("initialize built: uses the synthesized bundle, cast path never consults the shipped fallback for bundle actors, deck is the measured stretcher deck", async () => {
    const { deps, used } = initDeps();
    const outcome = await builtBundlePlay.initialize(deps as never);
    expect(outcome).toBe("built");
    expect(used).toHaveLength(1);
    expect(builtBundlePlay.isPlaying()).toBe(true);
    expect(builtBundlePlay.isRefusedForLearner()).toBe(false);

    const fallback = vi.fn(() => "/generated-humanoids/shipped.glb");
    expect(builtBundlePlay.castPath({ actorId: "patient_f4_v1" }, fallback)).toBe(`${API}/scenarios/${CASE_ID}/built-bundle/files/a0glb`);
    expect(fallback).not.toHaveBeenCalled();
    expect(builtBundlePlay.castPath({ actorId: "someone_else" }, fallback)).toBe("/generated-humanoids/shipped.glb");
    expect(fallback).toHaveBeenCalledTimes(1);

    const builtSlot = new Group();
    builtSlot.userData["openClinXrBuiltStretcherSupport"] = true;
    expect(builtBundlePlay.deckTopY(0.55, builtSlot)).toBe(0.725);
    expect(builtBundlePlay.rigOverride()).toEqual({ rigUrl: `${API}/scenarios/${CASE_ID}/built-bundle/files/roomrig` });
    expect(builtBundlePlay.equipmentPath(undefined, { gltfFileName: "ecg-cart-12-lead.glb" })).toBe("/xr-assets/medical-equipment/ecg-cart-12-lead.glb");
  });

  it("initialize refused learner: no bundle is used and the learner state refuses", async () => {
    const { deps, used } = initDeps({
      fetchFn: (async () =>
        ({ ok: false, status: 409, json: async () => ({ error: LEARNER_REFUSAL_MESSAGE }) }) as Response) as typeof fetch,
    });
    const outcome = await builtBundlePlay.initialize(deps as never);
    expect(outcome).toBe("refused-learner");
    expect(used).toHaveLength(0);
    expect(builtBundlePlay.isRefusedForLearner()).toBe(true);
    expect(builtBundlePlay.isPlaying()).toBe(false);
    expect(builtBundlePlay.deckTopY(0.55)).toBe(0.55);
  });

  it("initialize refused preview honoured only when the server answered refused_preview", async () => {
    const { deps, used } = initDeps({
      facultyPreview: true,
      fetchFn: (async () =>
        ({
          ok: true,
          status: 200,
          json: async () => ({ play: "refused_preview", reason: "damaged_bundle", message: "A built file is damaged. Build the patient and room again." }),
        }) as Response) as typeof fetch,
    });
    const outcome = await builtBundlePlay.initialize(deps as never);
    expect(outcome).toBe("refused-preview");
    expect(used).toHaveLength(0);
    expect(builtBundlePlay.isRefusedForLearner()).toBe(false);

    const { documentRef, els } = fakeDocument();
    builtBundlePlay.paintRefusal(documentRef);
    expect(els.get("#explicit-case-message")!.textContent).toContain("damaged");

    // Same flag but a learner 409 body: not a faculty preview.
    const learnerDeps = initDeps({
      facultyPreview: true,
      fetchFn: (async () =>
        ({ ok: false, status: 409, json: async () => ({ error: LEARNER_REFUSAL_MESSAGE }) }) as Response) as typeof fetch,
    }).deps;
    expect(await builtBundlePlay.initialize(learnerDeps as never)).toBe("refused-learner");
    expect(builtBundlePlay.isRefusedForLearner()).toBe(true);
  });

  it("after-start hair failure stops into the refused learner screen instead of a bald patient", async () => {
    const { deps } = initDeps();
    expect(await builtBundlePlay.initialize(deps as never)).toBe("built");
    const { documentRef, els } = fakeDocument();
    builtBundlePlay.failAfterStart(documentRef, { kind: "hair", detail: "hair groom fetch 409" });
    expect(builtBundlePlay.isRefusedForLearner()).toBe(true);
    expect(els.get("#explicit-case-message")!.textContent).toBe(LEARNER_REFUSAL_MESSAGE);
    expect(els.get("#station-canvas")!.hidden).toBe(true);
    expect(els.get("#trace-actions")!.innerHTML).toBe("");
  });

  it("deckTopY applies the built stretcher deck only to a built stretcher slot; built chair and exam-surface keep their own height (P2)", async () => {
    const { deps } = initDeps();
    expect(await builtBundlePlay.initialize(deps as never)).toBe("built");

    const builtStretcher = new Group();
    builtStretcher.userData["openClinXrBuiltStretcherSupport"] = true;
    builtStretcher.userData["fixtureSlotId"] = "stretcher";
    expect(builtBundlePlay.deckTopY(0.55, builtStretcher)).toBe(0.725);

    const builtChair = new Group();
    builtChair.userData["fixtureSlotId"] = "patient_chair";
    builtChair.userData["seatHeightMeters"] = 0.45;
    expect(builtBundlePlay.deckTopY(0.45, builtChair)).toBe(0.45);

    const builtExamSurface = new Group();
    builtExamSurface.userData["fixtureSlotId"] = "exam_surface";
    builtExamSurface.userData["deckTopYMeters"] = 0.55;
    expect(builtBundlePlay.deckTopY(0.55, builtExamSurface)).toBe(0.55);

    // No support object at all: the caller's own height stands.
    expect(builtBundlePlay.deckTopY(0.55)).toBe(0.55);
    expect(builtBundlePlay.deckTopY(0.55, null)).toBe(0.55);
  });

  it("findStretcher prefers the built stretcher support slot over the procedural fallback", async () => {
    const { deps } = initDeps();
    expect(await builtBundlePlay.initialize(deps as never)).toBe("built");
    const root = new Group();
    const slot = new Group();
    slot.userData["openClinXrBuiltStretcherSupport"] = true;
    const actorSlot = new Group();
    root.add(slot, actorSlot);
    const fallback = vi.fn(() => null);
    expect(builtBundlePlay.findStretcher(actorSlot, fallback)).toBe(slot);
    expect(fallback).not.toHaveBeenCalled();
  });
});
