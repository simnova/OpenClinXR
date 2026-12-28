import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { describe, expect, it } from "vitest";
import {
  applyStationContextToDocument,
  createExplicitLearnerCaseContext,
  explicitScenarioIdFromSearch,
  learnerRuntimeAssetBundleIdFromLocation,
  resolveExplicitLearnerCase,
  selectedScenarioIdFromLocation,
  selectedStationIdFromLocation,
  validateExplicitCaseBody,
} from "./explicit-learner-case.js";

/**
 * U7 — an approved, newly written case really plays in the browser room.
 *
 * Known-good: the queue resolver already fetches authored bodies by id
 * and the bank cases chart/speak from fixtures.
 * Broken links (elephant §1): the room never held the resolved case, so
 * chart/dialogue/titles consulted only the bank; a slow or draft answer
 * left the ED bundle's chest-pain title and line on screen.
 */
const AUTHORED_ID = "authored_breathlessness_v1";
const MARKERS = ["CANARY-U7-HISTORY-11", "CANARY-U7-HIDDEN-99", "CANARY-U7-NOTES-77"];

const authoredLearnerView = {
  ...edChestPainScenario,
  scenarioId: AUTHORED_ID,
  version: 1,
  status: "approved",
  title: "67-year-old man with acute breathlessness",
  actors: edChestPainScenario.actors.map((actor) =>
    actor.role === "patient"
      ? {
          ...actor,
          actorId: "patient_james_okafor_v1",
          displayName: "James Okafor",
          openingUtterance: "Doctor, I have been wheezing all night",
        }
      : actor,
  ),
  chartInitialVitalsText: "HR 112 bpm",
};

function fetchReturning(respond: (url: string) => { ok?: boolean; status?: number; body: unknown }): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const result = respond(url);
    return {
      ok: result.ok ?? true,
      status: result.status ?? 200,
      json: async () => result.body,
    } as Response;
  }) as typeof fetch;
}

const chestRuntimeContext = {
  title: "ED Chest Pain With Nurse Interruption And Family Pressure",
  subtitle: "Curtained ED bay with stretcher, bedside monitor, ECG cart nearby, and hallway interruptions.",
  chiefConcern: "It feels heavy, like someone is sitting on my chest.",
  initialVitals: "BP 152/92, HR 104, RR 20, SpO2 96%",
  interruption: "Not charted — observe interruptions during the encounter",
  stageAriaLabel: "ED stage",
  canvasAriaLabel: "ED canvas",
  initialDialogueText: "Robert Hayes: It feels heavy, like someone is sitting on my chest.",
};

function contextFor(input: {
  requestedId: string;
  explicitId: string | null;
  bundleMismatch?: boolean;
}) {
  return createExplicitLearnerCaseContext({
    requestedScenarioId: () => input.requestedId,
    explicitScenarioId: () => input.explicitId,
    runtimeContext: () => chestRuntimeContext,
    isBundleMismatch: () => input.bundleMismatch ?? false,
  });
}

describe("a child case without a pediatrician's sign-off says so", () => {
  const PEDS_ID = "peds_asthma_parent_anxiety_v1";
  const note = "This child case has not yet been reviewed by a pediatrician.";

  it("labels the built-in child case and stays playable, with or without the server", async () => {
    for (const explicitId of [PEDS_ID, null]) {
      const ctx = contextFor({ requestedId: PEDS_ID, explicitId });
      expect(ctx.stationContext().caseReviewNote).toBe(note);
      await ctx.resolve("http://localhost:8787", fetchReturning(() => ({ ok: false, status: 404, body: { error: "not_found" } })));
      expect(ctx.stationContext().caseReviewNote).toBe(note);
      expect(ctx.message()).toBe("");
    }
  });

  it("drops the label once the server serves the approved case, and never labels an adult case", async () => {
    const approved = contextFor({ requestedId: PEDS_ID, explicitId: PEDS_ID });
    await approved.resolve("http://localhost:8787", fetchReturning(() => ({ body: { scenario: { ...authoredLearnerView, scenarioId: PEDS_ID } } })));
    expect(approved.resolution()?.kind).toBe("resolved");
    expect(approved.stationContext().caseReviewNote).toBeUndefined();
    const adult = contextFor({ requestedId: "ed_chest_pain_priority_v1", explicitId: null });
    expect(adult.stationContext().caseReviewNote).toBeUndefined();
  });
});

describe("explicit learner case resolution (U7)", () => {
  it("resolves an approved authored case absent from the bank through the learner address", async () => {
    const requests: string[] = [];
    const resolution = await resolveExplicitLearnerCase({
      requestedId: AUTHORED_ID,
      baseUrl: "http://localhost:8787",
      fetch: fetchReturning((url) => {
        requests.push(url);
        return { body: { scenario: authoredLearnerView } };
      }),
    });
    expect(resolution.kind).toBe("resolved");
    if (resolution.kind !== "resolved") throw new Error("unreachable");
    expect(resolution.source).toBe("api_authored");
    expect(resolution.scenario["title"]).toBe("67-year-old man with acute breathlessness");
    expect(requests).toEqual(["http://localhost:8787/scenarios/authored_breathlessness_v1"]);
  });

  it("the resolved case reaches title, chart and first sentence through the context helper — no chest pain text anywhere", async () => {
    const ctx = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    await ctx.resolve("http://localhost:8787", fetchReturning(() => ({ body: { scenario: authoredLearnerView } })));

    const station = ctx.stationContext();
    expect(station.title).toBe("67-year-old man with acute breathlessness");
    expect(station.chiefConcern).toBe("Doctor, I have been wheezing all night");
    expect(station.initialVitals).toBe("HR 112 bpm");
    expect(station.bundlePlaceholderNote).toBe("Room and people are placeholders for this case");
    expect(ctx.resolvedTitle()).toBe("67-year-old man with acute breathlessness");
    expect(ctx.scenarioForContext()?.["actors"]).toEqual(expect.arrayContaining([expect.objectContaining({ displayName: "James Okafor", openingUtterance: "Doctor, I have been wheezing all night" })]));
    expect(ctx.message()).toBe("");
    const serialized = JSON.stringify({ station, scenario: ctx.scenarioForContext() });
    expect(serialized).not.toContain("Robert Hayes");
    expect(serialized).not.toContain("sitting on my chest");
    expect(serialized).not.toContain("ED Chest Pain");
    expect(serialized).not.toContain("152/92");
  });

  it("a slow API leaves no wrong text on screen, then the late case replaces it", async () => {
    let release!: (value: Response) => void;
    const slowFetch = (async () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      })) as unknown as typeof fetch;
    const ctx = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    const pending = ctx.resolve("http://localhost:8787", slowFetch);

    const before = ctx.stationContext();
    const beforeSerialized = JSON.stringify({ before, scenario: ctx.scenarioForContext() });
    expect(beforeSerialized).not.toContain("Robert Hayes");
    expect(beforeSerialized).not.toContain("sitting on my chest");
    expect(beforeSerialized).not.toContain("ED Chest Pain");
    expect(before.chiefConcern).toBe("Not charted — obtain chief concern during the encounter");
    expect(ctx.scenarioForContext()).toBeUndefined();

    release({
      ok: true,
      status: 200,
      json: async () => ({ scenario: authoredLearnerView }),
    } as Response);
    await pending;
    await ctx.whenResolved();

    expect(ctx.stationContext().title).toBe("67-year-old man with acute breathlessness");
    expect(ctx.stationContext().initialVitals).toBe("HR 112 bpm");
    expect(ctx.scenarioForContext()?.["title"]).toBe("67-year-old man with acute breathlessness");
  });

  it("a wrong id in the answer is refused as could-not-load, with no silent change to the chest pain case", async () => {
    const ctx = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    const resolution = await ctx.resolve(
      "http://localhost:8787",
      fetchReturning(() => ({ body: { scenario: { ...authoredLearnerView, scenarioId: "some_other_case_v9" } } })),
    );
    expect(resolution.kind).toBe("could_not_load");
    expect(ctx.message()).toBe("This case could not be loaded");
    expect(ctx.scenarioForContext()).toBeUndefined();
    const serialized = JSON.stringify({ station: ctx.stationContext(), scenario: ctx.scenarioForContext() });
    expect(serialized).not.toContain("Robert Hayes");
    expect(serialized).not.toContain("chest");
    expect(serialized).not.toContain("James Okafor");
  });

  it("an unapproved case says so plainly — server refusal and draft body both", async () => {
    const refused = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    await refused.resolve(
      "http://localhost:8787",
      fetchReturning(() => ({ ok: false, status: 404, body: { error: "authored_scenario_not_approved", reason: "not_approved" } })),
    );
    expect(refused.message()).toBe("This case is not approved yet");
    expect(refused.scenarioForContext()).toBeUndefined();

    const draftBody = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    await draftBody.resolve(
      "http://localhost:8787",
      fetchReturning(() => ({ body: { scenario: { ...authoredLearnerView, status: "draft" } } })),
    );
    expect(draftBody.message()).toBe("This case is not approved yet");
    expect(JSON.stringify(draftBody.scenarioForContext() ?? "")).not.toContain("James Okafor");
  });

  it("private markers riding a body are stripped before the case reaches any reader", async () => {
    const poisoned = {
      ...authoredLearnerView,
      clinical: {
        history: [MARKERS[0]],
        medications: [MARKERS[2]],
        allergies: ["CANARY-U7-ALLERGIES-33"],
        initialVitals: { heartRateBpm: 113 },
        examination: ["CANARY-U7-EXAM-44"],
        investigations: ["CANARY-U7-TESTS-55"],
      },
      actors: authoredLearnerView.actors.map((actor) =>
        actor.role === "patient" ? { ...actor, hiddenFacts: [MARKERS[1]] } : actor,
      ),
    };
    const ctx = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    const resolution = await ctx.resolve("http://localhost:8787", fetchReturning(() => ({ body: { scenario: poisoned } })));
    expect(resolution.kind).toBe("resolved");
    const serialized = JSON.stringify({
      scenario: ctx.scenarioForContext(),
      station: ctx.stationContext(),
    });
    for (const marker of MARKERS) {
      expect(serialized).not.toContain(marker);
    }
    expect(serialized).not.toContain("HR 113");
    expect(ctx.stationContext().initialVitals).toBe("HR 112 bpm");
  });

  it("the built-in chest pain case behaves exactly as before, with and without an API answer", async () => {
    const withApi = contextFor({ requestedId: "ed_chest_pain_priority_v1", explicitId: "ed_chest_pain_priority_v1" });
    await withApi.resolve(
      "http://localhost:8787",
      fetchReturning(() => ({ ok: false, status: 404, body: { error: "authored_scenario_not_found" } })),
    );
    expect(withApi.message()).toBe("");
    expect(withApi.stationContext().title).toBe(chestRuntimeContext.title);
    expect(withApi.stationContext().chiefConcern).toBe("It feels heavy, like someone is sitting on my chest.");
    expect(withApi.stationContext().initialVitals).toBe("BP 152/92, HR 104, RR 20, SpO2 96%");
    expect(withApi.stationContext().bundlePlaceholderNote).toBeUndefined();
    expect(withApi.scenarioForContext()).toBeUndefined();

    const offline = contextFor({ requestedId: "ed_chest_pain_priority_v1", explicitId: "ed_chest_pain_priority_v1" });
    await offline.resolve(undefined);
    expect(offline.scenarioForContext()).toBeUndefined();

    const notExplicit = contextFor({ requestedId: "ed_chest_pain_priority_v1", explicitId: null });
    const resolution = await notExplicit.resolve("http://localhost:8787", fetchReturning(() => ({ body: {} })));
    expect(resolution.kind).toBe("not_explicit");
    expect(notExplicit.message()).toBe("");
  });

  it("an explicit non-bank id with no API address could not be loaded — never the chest pain case", async () => {
    const ctx = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    await ctx.resolve(undefined);
    expect(ctx.message()).toBe("This case could not be loaded");
    expect(JSON.stringify(ctx.stationContext())).not.toContain("Robert Hayes");
  });

  it("U7b: while an authored case is still arriving it says loading, carries no tags or answers yet", async () => {
    let release!: (value: Response) => void;
    const slowFetch = (async () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      })) as unknown as typeof fetch;
    const ctx = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    const pending = ctx.resolve("http://localhost:8787", slowFetch);
    // The startup bundle stamps the asked id, so the raw match fact is false
    // (contextFor passes bundleMismatch: false by default); the effective
    // one-fact bundleMismatch() is what every reader must consume.
    expect(ctx.bundleMismatch()).toBe(true);
    expect(ctx.loadingMessage()).toBe("Loading this case...");
    expect(ctx.message()).toBe("Loading this case...");
    expect(ctx.authoredTraceTags()).toEqual([]);
    expect(ctx.answerLineForTraceTag("encounter_opening")).toBeUndefined();
    expect(ctx.actorNameForSlot("primary_patient")).toBeUndefined();
    release({
      ok: true,
      status: 200,
      json: async () => ({ scenario: authoredLearnerView }),
    } as Response);
    await pending;
    expect(ctx.loadingMessage()).toBe("");
  });

  it("U7b: a resolved authored case drives its own trace tags, button labels and answer lines", async () => {
    const authoredWithAnswers = {
      ...authoredLearnerView,
      actors: [
        {
          actorId: "patient_james_okafor_v1",
          role: "patient",
          displayName: "James Okafor",
          openingUtterance: "Doctor, I have been wheezing all night",
        },
        {
          actorId: "nurse_sarah_linden_v1",
          role: "nurse",
          displayName: "Sarah Linden",
          openingUtterance: "Observations are running, James — your breathing still sounds tight.",
        },
      ],
      requiredTraceTags: ["encounter_opening", "observation_update", "unmapped_tag"],
      reviewRubric: [
        { rubricId: "encounter_opening", label: "Patient opening", requiredTraceTags: ["encounter_opening"] },
        { rubricId: "observation", label: "Hear the nurse observation update", requiredTraceTags: ["observation_update"] },
      ],
      eventSchedule: [
        { eventId: "nurse_observation", atSecond: 60, actorId: "nurse_sarah_linden_v1", tag: "observation_update" },
      ],
    };
    const ctx = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    await ctx.resolve("http://localhost:8787", fetchReturning(() => ({ body: { scenario: authoredWithAnswers } })));

    expect(ctx.authoredTraceTags()).toEqual(["encounter_opening", "observation_update", "unmapped_tag"]);
    expect(ctx.traceTagLabel("observation_update")).toBe("Hear the nurse observation update");
    expect(ctx.traceTagLabel("unmapped_tag")).toBe("unmapped tag");
    expect(ctx.answerLineForTraceTag("encounter_opening")).toBe(
      "James Okafor: Doctor, I have been wheezing all night",
    );
    expect(ctx.answerLineForTraceTag("observation_update")).toBe(
      "Sarah Linden: Observations are running, James — your breathing still sounds tight.",
    );
    expect(ctx.answerLineForTraceTag("unmapped_tag")).toBe("No answer is written for this yet");
    expect(ctx.actorNameForSlot("primary_patient")).toBe("James Okafor");
    expect(ctx.actorNameForSlot("clinical_team")).toBe("Sarah Linden");
    expect(ctx.actorNameForSlot("family_or_observer")).toBeNull();
    expect(ctx.actorNameForSlot("additional_cast")).toBeNull();
    const serialized = JSON.stringify({
      tags: ctx.authoredTraceTags(),
      answers: ["encounter_opening", "observation_update", "unmapped_tag"].map((tag) => ctx.answerLineForTraceTag(tag)),
    });
    expect(serialized).not.toContain("Robert Hayes");
    expect(serialized).not.toContain("Alvarez");
    expect(serialized).not.toContain("sitting on my chest");
  });

  it("U7b: a refused authored case carries no tags and no answers; a built-in case is not authored mode", async () => {
    const refused = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    await refused.resolve(
      "http://localhost:8787",
      fetchReturning(() => ({ ok: false, status: 404, body: { error: "authored_scenario_not_approved", reason: "not_approved" } })),
    );
    expect(refused.loadingMessage()).toBe("");
    expect(refused.authoredTraceTags()).toEqual([]);
    expect(refused.answerLineForTraceTag("encounter_opening")).toBeUndefined();

    const builtIn = contextFor({ requestedId: "ed_chest_pain_priority_v1", explicitId: "ed_chest_pain_priority_v1" });
    await builtIn.resolve(
      "http://localhost:8787",
      fetchReturning(() => ({ ok: false, status: 404, body: { error: "authored_scenario_not_found" } })),
    );
    expect(builtIn.loadingMessage()).toBe("");
    expect(builtIn.authoredTraceTags()).toBeUndefined();
    expect(builtIn.answerLineForTraceTag("history_opqrst")).toBeUndefined();
    expect(builtIn.traceTagLabel("history_opqrst")).toBe("history opqrst");
    expect(builtIn.actorNameForSlot("primary_patient")).toBeUndefined();
  });

  it("U7b: manifest evidence override carries the case's own lines in authored mode only", async () => {
    const pendingCtx = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    expect(pendingCtx.manifestEvidenceOverride()).toEqual({
      title: "Authored Breathlessness",
      chiefConcern: "Not charted — obtain chief concern during the encounter",
      dialogueTraceTags: [],
      actorRoster: [],
      equipmentIds: [],
    });

    const ctx = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    await ctx.resolve("http://localhost:8787", fetchReturning(() => ({ body: { scenario: authoredLearnerView } })));
    expect(ctx.manifestEvidenceOverride()?.title).toBe("67-year-old man with acute breathlessness");
    expect(ctx.manifestEvidenceOverride()?.chiefConcern).toBe("Doctor, I have been wheezing all night");

    const builtIn = contextFor({ requestedId: "ed_chest_pain_priority_v1", explicitId: "ed_chest_pain_priority_v1" });
    expect(builtIn.manifestEvidenceOverride()).toBeUndefined();
  });

  it("U7b: asLearnerRecord is not part of the module surface (no caller outside its own module)", async () => {
    const sourceModule = await import("./learner-exam-scenario-source.js");
    expect("asLearnerRecord" in sourceModule).toBe(false);
  });

  it("U7c: panel placeholder is only the loading/refusal line while an authored case is pending or refused; equipment line is the case's own after resolve", async () => {
    let release!: (value: Response) => void;
    const slowFetch = (async () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      })) as unknown as typeof fetch;
    const pendingCtx = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    const pending = pendingCtx.resolve("http://localhost:8787", slowFetch);
    expect(pendingCtx.clinicalPanelPlaceholderMessage()).toBe("Loading this case...");
    expect(pendingCtx.authoredEquipmentLine()).toBeUndefined();
    release({
      ok: true,
      status: 200,
      json: async () => ({ scenario: { ...authoredLearnerView, equipment: ["ECG machine", "Pulse oximeter"] } }),
    } as Response);
    await pending;
    expect(pendingCtx.clinicalPanelPlaceholderMessage()).toBeNull();
    expect(pendingCtx.authoredEquipmentLine()).toBe("ECG machine, Pulse oximeter");

    const refused = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    await refused.resolve(
      "http://localhost:8787",
      fetchReturning(() => ({ ok: false, status: 404, body: { error: "authored_scenario_not_approved", reason: "not_approved" } })),
    );
    expect(refused.clinicalPanelPlaceholderMessage()).toBe("This case is not approved yet");
    expect(refused.authoredEquipmentLine()).toBeUndefined();

    const noEquipment = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    await noEquipment.resolve("http://localhost:8787", fetchReturning(() => ({ body: { scenario: { ...authoredLearnerView, equipment: [] } } })));
    expect(noEquipment.authoredEquipmentLine()).toBe("none");

    const builtIn = contextFor({ requestedId: "ed_chest_pain_priority_v1", explicitId: "ed_chest_pain_priority_v1" });
    expect(builtIn.clinicalPanelPlaceholderMessage()).toBeNull();
    expect(builtIn.authoredEquipmentLine()).toBeUndefined();
  });

  it("U7c: a touch-response line the author wrote is reachable by its button label and answer text; scheduled and touch tags join the buttons", async () => {
    const authoredWithTouch = {
      ...authoredLearnerView,
      actors: [
        {
          actorId: "patient_james_okafor_v1",
          role: "patient",
          displayName: "James Okafor",
          openingUtterance: "Doctor, I have been wheezing all night",
          bodyMechanics: {
            touchResponses: [
              {
                region: "chest_L",
                responseKind: "guarding",
                forceThreshold: 0.4,
                emotionEventId: "touch_chest_l_v1",
                emotion: "pain",
                responseClip: "openclinxr_role_touch_chest_L",
                dialogueLine: "Ow — that pressure hurts.",
                traceTag: "patient_pressed_chest",
              },
            ],
          },
        },
        {
          actorId: "nurse_sarah_linden_v1",
          role: "nurse",
          displayName: "Sarah Linden",
          openingUtterance: "Observations are running, James — your breathing still sounds tight.",
        },
      ],
      requiredTraceTags: ["encounter_opening"],
      equipment: ["ECG machine"],
      reviewRubric: [
        { rubricId: "encounter_opening", label: "Patient opening", requiredTraceTags: ["encounter_opening"] },
        { rubricId: "touch", label: "Press the sore spot", requiredTraceTags: ["patient_pressed_chest"] },
        { rubricId: "nurse_obs", label: "Hear the nurse observation update", requiredTraceTags: ["observation_update"] },
      ],
      eventSchedule: [
        { eventId: "nurse_observation", atSecond: 60, actorId: "nurse_sarah_linden_v1", tag: "observation_update" },
      ],
    };
    const ctx = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    await ctx.resolve("http://localhost:8787", fetchReturning(() => ({ body: { scenario: authoredWithTouch } })));
    expect(ctx.authoredTraceTags()).toEqual(["encounter_opening", "observation_update", "patient_pressed_chest"]);
    expect(ctx.traceTagLabel("patient_pressed_chest")).toBe("Press the sore spot");
    expect(ctx.traceTagLabel("observation_update")).toBe("Hear the nurse observation update");
    expect(ctx.answerLineForTraceTag("patient_pressed_chest")).toBe("James Okafor: Ow — that pressure hurts.");
    expect(ctx.answerLineForTraceTag("observation_update")).toBe(
      "Sarah Linden: Observations are running, James — your breathing still sounds tight.",
    );
    expect(ctx.authoredEquipmentLine()).toBe("ECG machine");
  });

  it("validateExplicitCaseBody refuses thin and malformed bodies", () => {
    expect(validateExplicitCaseBody({ scenario: { scenarioId: AUTHORED_ID, status: "approved" } }, AUTHORED_ID).ok).toBe(false);
    expect(
      validateExplicitCaseBody(
        { scenario: { ...authoredLearnerView, actors: "not-an-array" } },
        AUTHORED_ID,
      ).ok,
    ).toBe(false);
    expect(validateExplicitCaseBody({ scenario: authoredLearnerView }, AUTHORED_ID).ok).toBe(true);
    expect(validateExplicitCaseBody(null, AUTHORED_ID)).toEqual({ ok: false, kind: "could_not_load" });
  });

  it("address choosing: query id wins, then stored, then the default; explicit means the query", () => {
    expect(explicitScenarioIdFromSearch("?scenarioId=abc_v1")).toBe("abc_v1");
    expect(explicitScenarioIdFromSearch("?openclinxrScenarioId=xyz_v1")).toBe("xyz_v1");
    expect(explicitScenarioIdFromSearch("?scenarioId=%20")).toBeNull();
    expect(explicitScenarioIdFromSearch("?other=1")).toBeNull();
    expect(selectedScenarioIdFromLocation({ search: "?scenarioId=q_v1", storedId: "s_v1", fallbackId: "d_v1" })).toBe("q_v1");
    expect(selectedScenarioIdFromLocation({ search: "", storedId: "s_v1", fallbackId: "d_v1" })).toBe("s_v1");
    expect(selectedScenarioIdFromLocation({ search: "", storedId: null, fallbackId: "d_v1" })).toBe("d_v1");
  });

  it("choosing helpers moved from main keep their exact rules", () => {
    expect(selectedStationIdFromLocation({ search: "?stationId= s1 ", storedId: "s0" })).toBe("s1");
    expect(selectedStationIdFromLocation({ search: "", storedId: " s0 " })).toBe("s0");
    expect(selectedStationIdFromLocation({ search: "", storedId: null })).toBeNull();
    expect(learnerRuntimeAssetBundleIdFromLocation({ search: "?runtimeAssetBundleId=b1", storedId: "b0" })).toEqual({
      bundleId: "b1",
      fromQuery: true,
    });
    expect(learnerRuntimeAssetBundleIdFromLocation({ search: "", storedId: "b0" })).toEqual({ bundleId: "b0", fromQuery: false });
    expect(learnerRuntimeAssetBundleIdFromLocation({ search: "", storedId: null })).toEqual({
      bundleId: "ed_chest_pain_local_encounter",
      fromQuery: false,
    });
  });

  it("applyStationContextToDocument writes title, chart, dialogue, refusal and placeholder note", async () => {
    const sinks = new Map<string, { textContent: string; dataset: Record<string, string>; setAttribute: (k: string, v: string) => void }>();
    const makeSink = (key: string) => {
      const sink = { textContent: "", dataset: {} as Record<string, string>, setAttribute: () => {} };
      sinks.set(key, sink);
      return sink;
    };
    const ehr = [makeSink("ehr0"), makeSink("ehr1"), makeSink("ehr2")];
    const fakeDocument = {
      querySelector: (selector: string) => sinks.get(selector) ?? makeSink(selector),
      querySelectorAll: (selector: string) => (selector === ".ehr-panel dd" ? ehr : []),
    };
    const ctx = contextFor({ requestedId: AUTHORED_ID, explicitId: AUTHORED_ID });
    await ctx.resolve("http://localhost:8787", fetchReturning(() => ({ body: { scenario: authoredLearnerView } })));
    applyStationContextToDocument({
      document: fakeDocument as never,
      stationContext: ctx.stationContext(),
      initialDialogueText: "James Okafor: Doctor, I have been wheezing all night",
      message: ctx.message(),
    });
    expect(sinks.get("header h1")?.textContent).toBe("67-year-old man with acute breathlessness");
    expect(ehr[0]?.textContent).toBe("Doctor, I have been wheezing all night");
    expect(ehr[1]?.textContent).toBe("HR 112 bpm");
    expect(sinks.get("#dialogue-line")?.textContent).toBe("James Okafor: Doctor, I have been wheezing all night");
    expect(sinks.get("#room-placeholder-note")?.textContent).toBe("Room and people are placeholders for this case");
    expect(sinks.get("#explicit-case-message")?.textContent).toBe("");
    expect(sinks.get("[data-ehr-vitals-charted]")?.dataset["ehrVitalsCharted"]).toBe("true");
  });
});
