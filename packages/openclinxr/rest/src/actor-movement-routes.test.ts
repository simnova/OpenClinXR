/**
 * PHY10 route proof (no real motion service): /actor-response carries a
 * movement id + pending ref for an exam request and returns before the
 * motion job settles; GET .../actor-movements/:ref then serves the checked
 * clip. A normal question carries no movement and never calls the service.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_DEV_AUTH_SECRET, signAuthToken } from "@openclinxr/auth";
import { createDefaultScenarioRuntime, ScenarioRuntime } from "@openclinxr/scenario-runtime";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiApplication } from "./index.js";
import { registerEncounterSessionRoutes } from "./routes/encounter-session-routes.js";
import { registerReviewRoutes } from "./routes/review-routes.js";
import { registerSessionRoutes } from "./routes/session-routes.js";

const frames = 90;
function liveClipJson(): string {
  return JSON.stringify({
    ok: true,
    status: "done",
    source: "live",
    movement: "raise-right-arm",
    frames,
    fps: 30,
    duration: 3,
    tracks: {
      "upperarm01.R": Array.from({ length: frames * 3 }, () => 0),
      "wrist.R": Array.from({ length: frames * 3 }, () => 0),
    },
    checks: { passed: true, failed: [] },
    elapsedMs: 42,
  });
}

function learnerHeaders() {
  // No Authorization header: the dev-default identity (allowDevDefaultIdentity
  // in composeApp) is what the existing actor-response API tests use.
  void signAuthToken;
  void DEFAULT_DEV_AUTH_SECRET;
  return { "content-type": "application/json" };
}

function composeApp() {
  return ApiApplication.create()
    .withContext(createDefaultScenarioRuntime(), {}, { auth: { allowDevDefaultIdentity: true } })
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerSessionRoutes(app, ctx);
      registerEncounterSessionRoutes(app, ctx);
      registerReviewRoutes(app, ctx);
    })
    .build().app;
}

type ActorResponseBody = {
  movement: { id: string | null; refId: string | null; state: string; reason?: string };
  response: { text: string };
};

describe("PHY10 actor movement routes", () => {
  let poseDir: string;
  let sessionStationRunId: string;
  let app: ReturnType<typeof composeApp>;

  beforeAll(async () => {
    poseDir = mkdtempSync(join(tmpdir(), "phy10-test-"));
    writeFileSync(
      join(poseDir, "pose.json"),
      JSON.stringify({ schema: "openclinxr.settled-pose.v1", bones: { root: [0, 0, 0, 1] }, posture: "seated" }),
    );
    vi.stubEnv("OPENCLINXR_RESTING_POSE_FILE", join(poseDir, "pose.json"));
    vi.stubEnv("OPENCLINXR_MOTION_ACTOR_GLB", "/tmp/person.glb");
  });

  // Fresh app + session per test: station run ids are deterministic per
  // runtime, and a second turn on one session is not what this test is about.
  beforeEach(async () => {
    app = composeApp();
    const session = await app.request("/sessions", {
      method: "POST",
      headers: learnerHeaders(),
      body: JSON.stringify({ learnerId: "learner_001", consentAccepted: true }),
    });
    expect(session.status).toBe(201);
    const body = (await session.json()) as { stationRunId: string };
    sessionStationRunId = body.stationRunId;
    const encounter = await app.request(`/sessions/${sessionStationRunId}/start-encounter`, {
      method: "POST",
      headers: learnerHeaders(),
      body: JSON.stringify({ atSecond: 0 }),
    });
    expect(encounter.status).toBe(200);
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(poseDir, { recursive: true, force: true });
  });

  let turnClock = 0;
  async function actorResponse(learnerUtterance: string) {
    turnClock += 10;
    const response = await app.request(`/sessions/${sessionStationRunId}/actor-response`, {
      method: "POST",
      headers: learnerHeaders(),
      body: JSON.stringify({
        actorId: "patient_robert_hayes_v1",
        learnerUtterance,
        atSecond: turnClock,
        traceContextTags: [],
      }),
    });
    if (response.status >= 400) console.log("actorResponse failed", response.status, await response.clone().text());
    return response;
  }

  it("exam request: response returns pending before the motion job settles, then GET serves the checked clip", async () => {
    vi.stubEnv("OPENCLINXR_MOTION_SERVICE_URL", "http://127.0.0.1:18991");
    let releaseMotion: ((response: Response) => void) | undefined;
    const motionGate = new Promise<Response>((resolve) => {
      releaseMotion = resolve;
    });
    const generateBodies: unknown[] = [];
    const realFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { body?: string }) => {
        if (!String(url).startsWith("http://127.0.0.1:18991")) return realFetch(url, init as RequestInit);
        generateBodies.push(JSON.parse(init?.body ?? "{}") as unknown);
        return motionGate;
      }),
    );

    const response = await actorResponse("can you raise your right arm?");
    expect(response.status).toBe(201);
    const body = (await response.json()) as ActorResponseBody;
    // The reply is already there while the motion job is still gated:
    // the spoken reply did not wait for the movement.
    expect(body.response.text.trim().length).toBeGreaterThan(0);
    expect(body.movement).toMatchObject({ id: "raise-right-arm", state: "pending" });
    expect(body.movement.refId).toBeTruthy();
    await vi.waitFor(() => expect(generateBodies).toHaveLength(1));
    expect(generateBodies[0]).toMatchObject({ movement: "raise-right-arm", person: "patient_robert_hayes_v1", posture: "seated" });

    releaseMotion?.(
      new Response(liveClipJson(), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const fetched = await app.request(
      `/sessions/${sessionStationRunId}/actor-movements/${body.movement.refId}`,
    );
    expect(fetched.status).toBe(200);
    const fetchedBody = (await fetched.json()) as {
      movementId: string;
      state: string;
      clip: { frames: number; checks: { passed: boolean } };
    };
    expect(fetchedBody).toMatchObject({ movementId: "raise-right-arm", state: "live" });
    expect(fetchedBody.clip.frames).toBe(frames);
    expect(fetchedBody.clip.checks.passed).toBe(true);
  });

  it("normal question: no movement, service never called", async () => {
    vi.stubEnv("OPENCLINXR_MOTION_SERVICE_URL", "http://127.0.0.1:18991");
    const realFetch = globalThis.fetch;
    let motionCalls = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (!String(url).startsWith("http://127.0.0.1:18991")) return realFetch(url, init);
      motionCalls += 1;
      return new Response(liveClipJson(), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const response = await actorResponse("can you describe the chest pain?");
    expect(response.status).toBe(201);
    const body = (await response.json()) as ActorResponseBody;
    expect(body.movement).toMatchObject({ id: null, refId: null, state: "none", reason: "not_an_exam_request" });
    expect(motionCalls).toBe(0);
  });

  it("motion service off: exam request still answers, movement records motion_service_off", async () => {
    vi.stubEnv("OPENCLINXR_MOTION_SERVICE_URL", "");
    const response = await actorResponse("please raise your left arm");
    expect(response.status).toBe(201);
    const body = (await response.json()) as ActorResponseBody;
    expect(body.movement).toMatchObject({ id: "raise-left-arm", refId: null, state: "none", reason: "motion_service_off" });
  });

  it("non-loopback motion url is refused with a recorded reason", async () => {
    vi.stubEnv("OPENCLINXR_MOTION_SERVICE_URL", "http://192.168.1.5:18796");
    const response = await actorResponse("please wave at me");
    expect(response.status).toBe(201);
    const body = (await response.json()) as ActorResponseBody;
    expect(body.movement).toMatchObject({ id: "wave", state: "none", reason: "motion_service_url_not_loopback" });
  });

  function liveClipFor(movement: string, passed = true): string {
    return JSON.stringify({
      ok: true,
      status: "done",
      source: "live",
      movement,
      frames,
      fps: 30,
      duration: 3,
      tracks: { "upperarm01.R": Array.from({ length: frames * 3 }, () => 0) },
      checks: { passed, failed: passed ? [] : ["step"] },
      elapsedMs: 42,
    });
  }

  function stubMotionFetch(handler: (body: Record<string, unknown>) => Response | Promise<Response>) {
    const bodies: Array<Record<string, unknown>> = [];
    const realFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { body?: string }) => {
        if (!String(url).startsWith("http://127.0.0.1:18991")) return realFetch(url, init as RequestInit);
        const body = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
        bodies.push(body);
        return handler(body);
      }),
    );
    return bodies;
  }

  async function movementBody(learnerUtterance: string) {
    const response = await actorResponse(learnerUtterance);
    expect(response.status).toBe(201);
    return (await response.json()) as ActorResponseBody;
  }

  it("PHY12 fix 10: a movement that was not delivered does not set the last raised side", async () => {
    vi.stubEnv("OPENCLINXR_MOTION_SERVICE_URL", "http://127.0.0.1:18991");
    stubMotionFetch((body) => new Response(liveClipFor(String(body["movement"]), false), { status: 200 }));
    const first = await movementBody("can you raise your right arm?");
    expect(first.movement.state).toBe("pending");
    const fetched = await app.request(`/sessions/${sessionStationRunId}/actor-movements/${first.movement.refId}`);
    expect(fetched.status).toBe(200);
    expect(((await fetched.json()) as { state: string }).state).toBe("none");
    const second = await movementBody("can you raise the other arm?");
    expect(second.movement).toMatchObject({ id: null, state: "none", reason: "ambiguous_other_arm" });
  });

  it("PHY12 fix 10: a delivered movement sets the last raised side for 'the other arm'", async () => {
    vi.stubEnv("OPENCLINXR_MOTION_SERVICE_URL", "http://127.0.0.1:18991");
    stubMotionFetch((body) => new Response(liveClipFor(String(body["movement"])), { status: 200 }));
    const first = await movementBody("can you raise your right arm?");
    const fetched = await app.request(`/sessions/${sessionStationRunId}/actor-movements/${first.movement.refId}`);
    expect(fetched.status).toBe(200);
    const second = await movementBody("can you raise the other arm?");
    expect(second.movement).toMatchObject({ id: "raise-left-arm", state: "pending" });
  });

  it("PHY12 fix 9: each request in a session gets its own seed", async () => {
    vi.stubEnv("OPENCLINXR_MOTION_SERVICE_URL", "http://127.0.0.1:18991");
    const bodies = stubMotionFetch((body) => new Response(liveClipFor(String(body["movement"])), { status: 200 }));
    for (let request = 0; request < 2; request += 1) {
      const { movement } = await movementBody("can you shrug?");
      expect((await app.request(`/sessions/${sessionStationRunId}/actor-movements/${movement.refId}`)).status).toBe(200);
    }
    // Only this test asks for a shrug: jobs of earlier tests may still reach this stub.
    const seeds = bodies.filter((body) => body["movement"] === "shrug").map((body) => body["seed"]);
    expect(seeds).toHaveLength(2);
    expect(seeds[0]).not.toBe(seeds[1]);
    expect(seeds.every((seed) => typeof seed === "number" && seed !== 42)).toBe(true);
  });

  it("starts a named person's movement before the reply is written", async () => {
    vi.stubEnv("OPENCLINXR_MOTION_SERVICE_URL", "http://127.0.0.1:18991");
    const bodies = stubMotionFetch((body) => new Response(liveClipFor(String(body["movement"])), { status: 200 }));
    let startedBeforeReply = false;
    const original = ScenarioRuntime.prototype.generateActorResponse;
    vi.spyOn(ScenarioRuntime.prototype, "generateActorResponse").mockImplementation(async function (this: ScenarioRuntime, ...args) {
      await vi.waitFor(() => expect(bodies.some((body) => body["movement"] === "wave")).toBe(true));
      startedBeforeReply = true;
      return original.apply(this, args);
    });
    try {
      const body = await movementBody("can you wave?");
      expect(startedBeforeReply).toBe(true);
      expect(body.movement).toMatchObject({ id: "wave", state: "pending" });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("PHY12 fix 11: a finished movement is dropped after 2 minutes", async () => {
    vi.stubEnv("OPENCLINXR_MOTION_SERVICE_URL", "http://127.0.0.1:18991");
    stubMotionFetch((body) => new Response(liveClipFor(String(body["movement"])), { status: 200 }));
    const first = await movementBody("can you raise your right arm?");
    const fetched = await app.request(`/sessions/${sessionStationRunId}/actor-movements/${first.movement.refId}`);
    expect(fetched.status).toBe(200);
    const realNow = Date.now;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + 121_000);
    try {
      const expired = await app.request(`/sessions/${sessionStationRunId}/actor-movements/${first.movement.refId}`);
      expect(expired.status).toBe(404);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("PHY12 fix 11: finished movements are dropped when their session ends", async () => {
    vi.stubEnv("OPENCLINXR_MOTION_SERVICE_URL", "http://127.0.0.1:18991");
    stubMotionFetch((body) => new Response(liveClipFor(String(body["movement"])), { status: 200 }));
    const first = await movementBody("can you raise your right arm?");
    const fetched = await app.request(`/sessions/${sessionStationRunId}/actor-movements/${first.movement.refId}`);
    expect(fetched.status).toBe(200);
    const ended = await app.request(`/sessions/${sessionStationRunId}/end-encounter`, {
      method: "POST",
      headers: learnerHeaders(),
      body: JSON.stringify({ atSecond: 600 }),
    });
    expect(ended.status).toBe(200);
    const gone = await app.request(`/sessions/${sessionStationRunId}/actor-movements/${first.movement.refId}`);
    expect(gone.status).toBe(404);
  });

  it("PHY14 item 4: a late clip failure after the reply is recorded in trace evidence only, never as learner text", async () => {
    vi.stubEnv("OPENCLINXR_MOTION_SERVICE_URL", "http://127.0.0.1:18991");
    // The clip fails its checks, so the movement settles to none -- after
    // the spoken reply has already gone out saying yes.
    stubMotionFetch((requestBody) => new Response(liveClipFor(String(requestBody["movement"]), false), { status: 200 }));
    const response = await actorResponse("can you raise your right arm?");
    expect(response.status).toBe(201);
    const body = (await response.json()) as ActorResponseBody;
    expect(body.response.text.trim().length).toBeGreaterThan(0);
    expect(body.movement).toMatchObject({ id: "raise-right-arm", state: "pending" });
    const fetched = await app.request(`/sessions/${sessionStationRunId}/actor-movements/${body.movement.refId}`);
    expect(fetched.status).toBe(200);
    const fetchedBody = (await fetched.json()) as { state: string; reason?: string };
    expect(fetchedBody.state).toBe("none");
    // The failure is in the trace evidence...
    await vi.waitFor(async () => {
      const eventsResponse = await app.request(`/sessions/${sessionStationRunId}/trace-events`);
      expect(eventsResponse.status).toBe(200);
      const events = (await eventsResponse.json()) as Array<{
        eventType: string;
        source: string;
        actorId?: string;
        payload?: Record<string, unknown>;
      }>;
      const failure = events.find((event) => event.eventType === "actor.movement.failed");
      expect(failure?.source).toBe("session-state");
      expect(failure?.payload).toMatchObject({ movementId: "raise-right-arm" });
      expect(typeof failure?.payload?.["reason"]).toBe("string");
    });
    // ...and never in learner-visible text: the reply that already went
    // out carries no failure wording.
    expect(body.response.text).not.toContain("checks_not_passed");
    expect(body.response.text.toLowerCase()).not.toContain("failed");
  });

  it("unknown movement ref is 404", async () => {
    const response = await app.request(`/sessions/${sessionStationRunId}/actor-movements/mv_nope`);
    expect(response.status).toBe(404);
  });
});
