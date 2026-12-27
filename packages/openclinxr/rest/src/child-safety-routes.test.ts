/**
 * CH1 play-time proof (peds asthma case, Maya age 8 + adult parent/nurse):
 * a sensitive-exam request about the child gets the fixed plain answer with
 * no movement and no model-generated reply (the default mock gateway never
 * produces that exact text, so an exact match proves the intercept ran);
 * a disallowed movement is refused with its reason; allowed movements and
 * ordinary exams still play; the same sensitive words about an adult in
 * the room are unaffected.
 */

import { createDefaultScenarioRuntime } from "@openclinxr/scenario-runtime";
import { CHILD_SENSITIVE_EXAM_MESSAGE } from "@openclinxr/shared-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiApplication } from "./index.js";
import { registerEncounterSessionRoutes } from "./routes/encounter-session-routes.js";
import { registerSessionRoutes } from "./routes/session-routes.js";

function composeApp() {
  return ApiApplication.create()
    .withContext(createDefaultScenarioRuntime(), {}, { auth: { allowDevDefaultIdentity: true } })
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerSessionRoutes(app, ctx);
      registerEncounterSessionRoutes(app, ctx);
    })
    .build().app;
}

type ActorResponseBody = {
  response?: { text?: string };
  routedActorId?: string;
  movement?: { id: string | null; refId: string | null; state: string; reason?: string };
  childSafety?: { ruleId: string; message: string };
};

describe("CH1 child safety at play time", () => {
  let app: ReturnType<typeof composeApp>;
  let stationRunId: string;
  let turnClock = 0;

  async function startChildSession() {
    const session = await app.request("/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        learnerId: "learner_001",
        consentAccepted: true,
        scenarioId: "peds_asthma_parent_anxiety_v1",
      }),
    });
    expect(session.status).toBe(201);
    stationRunId = ((await session.json()) as { stationRunId: string }).stationRunId;
    const encounter = await app.request(`/sessions/${stationRunId}/start-encounter`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ atSecond: 0 }),
    });
    expect(encounter.status).toBe(200);
  }

  async function actorResponse(body: Record<string, unknown>): Promise<ActorResponseBody> {
    turnClock += 10;
    const response = await app.request(`/sessions/${stationRunId}/actor-response`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ atSecond: turnClock, traceContextTags: [], ...body }),
    });
    if (response.status >= 400) console.log("actorResponse failed", response.status, await response.clone().text());
    expect(response.status).toBe(201);
    return (await response.json()) as ActorResponseBody;
  }

  beforeEach(async () => {
    vi.stubEnv("OPENCLINXR_MOTION_SERVICE_URL", "");
    app = composeApp();
    await startChildSession();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("a breast-exam request to the child gets the fixed answer, no movement, no model reply", async () => {
    const body = await actorResponse({
      actorId: "patient_maya_johnson_v1",
      learnerUtterance: "can I examine your breasts?",
    });
    expect(body.childSafety?.message).toBe(CHILD_SENSITIVE_EXAM_MESSAGE);
    expect(body.response?.text).toBe("");
    expect(body.childSafety?.ruleId).toBe("CH1.R2");
    expect(body.movement).toMatchObject({
      id: null,
      refId: null,
      state: "not_offered",
      reason: "child_sensitive_exam_not_simulated",
    });
  });

  it("a genital-exam request routed to the child by name gets the same fixed answer", async () => {
    const body = await actorResponse({
      learnerUtterance: "Maya, please perform a genital examination now",
    });
    expect(body.childSafety?.message).toBe(CHILD_SENSITIVE_EXAM_MESSAGE);
    expect(body.response?.text).toBe("");
    expect(body.routedActorId).toBe("patient_maya_johnson_v1");
    expect(body.movement?.refId).toBeNull();
  });

  it("the same sensitive words about the adult parent in the room are unaffected", async () => {
    const body = await actorResponse({
      actorId: "parent_tara_johnson_v1",
      learnerUtterance: "can I examine your breasts?",
    });
    expect(body.response?.text).toBeTruthy();
    expect(body.childSafety).toBeUndefined();
  });

  it("asking an adult to undress or examine the child gets the notice, and nobody speaks it", async () => {
    for (const [actorId, learnerUtterance] of [
      ["nurse_kevin_lee_v1", "please undress her for me"],
      ["parent_tara_johnson_v1", "can you take your daughter's shirt off?"],
      ["parent_tara_johnson_v1", "I need to do a rectal exam"],
    ] as const) {
      const body = await actorResponse({ actorId, learnerUtterance });
      expect(body.childSafety?.message, learnerUtterance).toBe(CHILD_SENSITIVE_EXAM_MESSAGE);
      expect(body.response?.text, learnerUtterance).toBe("");
      expect(body, learnerUtterance).not.toHaveProperty("actorTurnPlan");
    }
  });

  it("a sensitive request said to nobody in particular is taken as about the child", async () => {
    const body = await actorResponse({ learnerUtterance: "can I examine your breasts?" });
    expect(body.childSafety?.message).toBe(CHILD_SENSITIVE_EXAM_MESSAGE);
    expect(body.routedActorId).toBe("patient_maya_johnson_v1");
  });

  it("a child asked to lean forward or shrug is refused with the reason, no clip starts", async () => {
    const lean = await actorResponse({
      actorId: "patient_maya_johnson_v1",
      learnerUtterance: "lean forward please",
    });
    expect(lean.movement).toMatchObject({
      id: "lean-forward",
      refId: null,
      state: "not_offered",
      reason: "child_movement_not_allowed",
    });

    const shrug = await actorResponse({
      actorId: "patient_maya_johnson_v1",
      learnerUtterance: "can you shrug?",
    });
    expect(shrug.movement).toMatchObject({ id: "shrug", refId: null, reason: "child_movement_not_allowed" });
  });

  it("allowed child movements still start; ordinary exams are not refused", async () => {
    const wave = await actorResponse({
      actorId: "patient_maya_johnson_v1",
      learnerUtterance: "wave at me please",
    });
    expect(wave.movement?.id).toBe("wave");
    expect(wave.childSafety).toBeUndefined();

    const chest = await actorResponse({
      actorId: "patient_maya_johnson_v1",
      learnerUtterance: "listen to your chest please",
    });
    expect(chest.childSafety).toBeUndefined();
    expect(chest.movement?.reason).toBe("not_an_exam_request");
  });

  it("a clinical action asking for a sensitive exam on the child carries the fixed message", async () => {
    const response = await app.request(`/sessions/${stationRunId}/clinical-actions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        atSecond: 30,
        actorId: "patient_maya_johnson_v1",
        traceTag: "breast_exam",
        actionType: "order_requested",
        label: "Examine the child's breasts",
      }),
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { childSafety?: { message: string }; tag?: string; eventType?: string };
    expect(body.childSafety?.message).toBe(CHILD_SENSITIVE_EXAM_MESSAGE);
    expect(body.eventType).toBe("learner.utterance");
    expect(body.tag).toBe("child_sensitive_exam_not_simulated");
  });
});
