/**
 * F4 — client play resolution for a built bundle.
 *
 * Known-good: authored cases today play the shipped cast pool and shipped
 * rooms (bundleMismatch hides them) while dialogue reads the authored case.
 * F4: an approved case with a verified bundle plays ONLY that bundle —
 * person, LOD catalog, hair index/groom, room and bundle equipment — and a
 * refused bundle never falls back to a shipped stand-in for learners.
 */
// (readFileSync removed: real-page-markup tests moved to apps/ui-xr/src/built-bundle-play-refused-screen.test.ts)
import { Group } from "three";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  builtBundleGlbUrlForActor,
  LEARNER_REFUSAL_MESSAGE,
  resolveBuiltBundlePlay,
  synthesizeLearnerBundleFromBuiltBundle,
  type BuiltBundleManifestBody,
} from "@xr-scene-lib/built-bundle";
import { builtBundlePlay, createExplicitLearnerCaseContext } from "@openclinxr/xr-scene";

const API = "http://127.0.0.1:3100";
const CASE_ID = "f4_built_case_v1";

type FakeEl = {
  id: string;
  hidden: boolean;
  disabled: boolean;
  text: string;
  innerHTML: string;
  textContent?: string;
  style: { display: string };
  classList: { add: () => void; remove: () => void; contains: () => boolean };
  getText: () => string;
  setText: (t: string) => void;
  getInnerHTML: () => string;
  setInnerHTML: (h: string) => void;
};

function realPageDocument() {
  const elements = new Map<string, FakeEl>();
  const make = (id: string) => {
    const el: FakeEl = {
      id, hidden: false, disabled: false, text: "", innerHTML: "",
      style: { display: "" },
      classList: { add() {}, remove() {}, contains() { return false; } },
      getText() { return el.textContent ?? el.text; },
      setText(t: string) { el.textContent = t; el.text = t; },
      getInnerHTML() { return el.innerHTML; },
      setInnerHTML(h: string) { el.innerHTML = h; },
    };
    Object.defineProperty(el, "textContent", { get() { return el.text; }, set(v: string) { el.text = v; }, configurable: true });
    elements.set(id, el);
    return el;
  };
  for (const id of [
    "explicit-case-message","station-canvas","trace-actions","input-capture-log",
    "exam-flow-panel","audio-unlock-button","enter-xr-button","runtime-station-label",
    "scene-boot-message","scene-boot-status","station-select","enter-full-vr-button",
  ]) make(id);
  const doc = {
    querySelector: (sel: string) => {
      if (String(sel).startsWith("#")) return elements.get(String(sel).slice(1)) ?? null;
      // simple class/tag fallback: return first element whose id matches common names
      return null;
    },
    querySelectorAll: (sel: string) => {
      const s = String(sel);
      if (s.startsWith("#")) {
        const el = elements.get(s.slice(1));
        return el ? [el] : [];
      }
      return [];
    },
  } as unknown as Document;
  const q = (sel: string) => doc.querySelector(sel) as unknown as FakeEl | null;
  return { doc, q };
}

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
      restingPose: `/scenarios/${CASE_ID}/built-bundle/files/a0pose`,
      skinHigh: `/scenarios/${CASE_ID}/built-bundle/skin/a0/manifest.json`,
      sha256: { glb: "b".repeat(64), restingPose: "c".repeat(64) },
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

  it("PHY12 fix 7: the built bundle's cast carries display names into the learner bundle", () => {
    const named: BuiltBundleManifestBody = {
      ...manifest,
      actors: [
        { ...manifest.actors[0]!, displayName: "Robert Hayes" },
        { actorId: "relative_lay2_0", role: "family", displayName: "Lay2 Relative", glb: `/scenarios/${CASE_ID}/built-bundle/files/a1glb` },
      ],
    };
    const play = resolveBuiltBundlePlay(named, { apiBaseUrl: API, caseId: CASE_ID });
    if (play.kind !== "built") throw new Error("unreachable");
    expect(play.actors.map((a) => a.displayName)).toEqual(["Robert Hayes", "Lay2 Relative"]);
    const bundle = synthesizeLearnerBundleFromBuiltBundle(play, {
      scenarioId: CASE_ID,
      version: 1,
      environmentId: "ob_triage_room_v1",
      stationId: "station_f4",
    });
    expect(bundle.actors.map((a) => [a.actorId, a.displayName])).toEqual([
      ["patient_f4_v1", "Robert Hayes"],
      ["relative_lay2_0", "Lay2 Relative"],
    ]);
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
    // PHY9: the resting-pose slot rides provenance like lod/hair.
    expect(bundle.actors[0]?.model.provenanceRefs).toContain(`built-bundle-resting-pose:${API}/scenarios/${CASE_ID}/built-bundle/files/a0pose`);
    expect(bundle.actors[0]?.model.provenanceRefs).toContain(`built-bundle-skin-high:${API}/scenarios/${CASE_ID}/built-bundle/skin/a0/manifest.json`);
    expect(bundle.environment.blob.url).toBe(`${API}/scenarios/${CASE_ID}/built-bundle/files/roomglb`);
    expect(bundle.equipment.map((row) => row.equipmentId)).toEqual(["ecg_cart_equipment"]);
    expect(bundle.equipment[0]?.model.blob.url).toBe(`${API}/scenarios/${CASE_ID}/built-bundle/files/e0glb`);
    expect(JSON.stringify(bundle)).not.toContain("generated-humanoids");
    expect(JSON.stringify(bundle)).not.toContain("/xr-assets/environment/");
    expect(JSON.stringify(bundle)).not.toContain("/xr-assets/medical-equipment/");
    // LAY2: no served layout = no planned placements (today's empty tables).
    expect(bundle.sceneManifest.actorPlacements).toEqual({});
    expect(bundle.sceneManifest.equipmentPlacements).toEqual({});
  });

  it("LAY2: a served layout becomes planned actor/equipment placements, support mount and learner start", () => {
    const withLayout: BuiltBundleManifestBody = {
      ...manifest,
      layout: {
        supports: [
          {
            actorId: "patient_f4_v1",
            glbFileName: "hospital-bed-sketchfab-ccby.glb",
            fixtureSlotId: "stretcher",
            position: { x: -0.875, z: -0.135 },
            headingRadians: Math.PI,
            footprintMeters: { w: 2.15, d: 0.98 },
            deckTopYMeters: 0.659,
          },
        ],
        actors: [
          {
            actorId: "patient_f4_v1",
            posture: "supine",
            position: { x: -0.875, z: -0.135 },
            headingRadians: 0,
            supportInstanceId: "ob_triage_room_v1:stretcher",
          },
        ],
        equipment: [
          { equipmentId: "bedside_monitor_equipment", position: { x: 1.6, z: 0.26 }, headingRadians: -Math.PI / 2, label: "Monitor" },
        ],
        wallFixtures: [
          { name: "Medical services panel", wall: "west", centre: { x: -2.275, y: 1.45, z: -0.5 }, lengthM: 1.58 },
        ],
        learnerStart: {
          position: { x: -0.5, y: 1.6, z: 0.7 },
          lookAt: { x: -1.425, y: 0.959, z: -0.135 },
        },
      },
    };
    const play = resolveBuiltBundlePlay(withLayout, { apiBaseUrl: API, caseId: CASE_ID });
    if (play.kind !== "built") throw new Error("unreachable");
    expect(play.layout?.learnerStart?.position).toEqual({ x: -0.5, y: 1.6, z: 0.7 });
    const bundle = synthesizeLearnerBundleFromBuiltBundle(play, {
      scenarioId: CASE_ID,
      version: 1,
      environmentId: "ob_triage_room_v1",
      stationId: "station_f4",
    });
    const patient = bundle.sceneManifest.actorPlacements["patient_f4_v1"];
    expect(patient?.slotKind).toBe("primary_patient");
    expect(patient?.posture).toBe("supine");
    expect(patient?.position).toEqual({ x: -0.875, y: 0, z: -0.135 });
    expect(patient?.headingRadians).toBe(0);
    expect(patient?.placementProvenance).toBe("authored_intent");
    // OB descriptor stretcher anchor is (-2.05, 0, -0.75): the offset the
    // supported-placement composition adds to reach the planned centre.
    expect(patient?.plantOffsetMeters?.x).toBeCloseTo(-0.875 - -2.05, 9);
    expect(patient?.plantOffsetMeters?.z).toBeCloseTo(-0.135 - -0.75, 9);
    expect(patient?.plantOffsetMeters?.y).toBe(0);
    expect(patient?.supportMount).toMatchObject({
      glbFileName: "hospital-bed-sketchfab-ccby.glb",
      fixtureSlotId: "stretcher",
      deckTopYMeters: 0.659,
    });
    expect(patient?.supportMount?.headingRadians).toBeCloseTo(Math.PI, 9);
    const monitor = bundle.sceneManifest.equipmentPlacements["bedside_monitor_equipment"];
    expect(monitor?.position).toEqual({ x: 1.6, y: 0, z: 0.26 });
    expect(monitor?.headingRadians).toBeCloseTo(-Math.PI / 2, 9);
    expect(bundle.sceneManifest.plannedWallFixtures?.[0]?.name).toBe("Medical services panel");
    expect(bundle.sceneManifest.plannedLearnerStart?.lookAt.x).toBeCloseTo(-1.425, 9);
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

/**
 * P2: the refused screen is tested against the REAL page markup — the
 * apps/ui-xr index.html shell plus the exact innerHTML template main.ts
 * builds the station page from — parsed by a minimal DOM, instead of a
 * (real-page-markup tests moved to apps/ui-xr/src/built-bundle-play-refused-screen.test.ts)
 */

// Mini-DOM / real-page-markup helpers moved to apps/ui-xr/src/built-bundle-play-refused-screen.test.ts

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

    const { doc, q } = realPageDocument();
    builtBundlePlay.paintRefusal(doc);
    expect(q("#explicit-case-message")!.getText()).toContain("damaged");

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
    const { doc, q } = realPageDocument();
    builtBundlePlay.failAfterStart(doc, { kind: "hair", detail: "hair groom fetch 409" });
    expect(builtBundlePlay.isRefusedForLearner()).toBe(true);
    expect(q("#explicit-case-message")!.getText()).toBe(LEARNER_REFUSAL_MESSAGE);
    expect(q("#station-canvas")!.hidden).toBe(true);
    expect(q("#trace-actions")!.getInnerHTML()).toBe("");
  });

  it("deckTopY applies the built stretcher deck only to a built stretcher slot; built chair and exam-surface keep their own height (P2)", async () => {
    const { deps } = initDeps();
    expect(await builtBundlePlay.initialize(deps as never)).toBe("built");

    const builtStretcher = new Group();
    builtStretcher.userData["openClinXrBuiltStretcherSupport"] = true;
    builtStretcher.userData["fixtureSlotId"] = "stretcher";
    expect(builtBundlePlay.deckTopY(0.55, builtStretcher)).toBe(0.725);

    // LAY2: a planned support's stamped measured deck wins over the constant.
    const plannedBed = new Group();
    plannedBed.userData["openClinXrBuiltStretcherSupport"] = true;
    plannedBed.userData["openClinXrPlannedSupport"] = true;
    plannedBed.userData["deckTopYMeters"] = 0.659;
    expect(builtBundlePlay.deckTopY(0.55, plannedBed)).toBe(0.659);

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
