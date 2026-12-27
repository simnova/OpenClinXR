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
import { createDefaultScenarioRuntime } from "@openclinxr/scenario-runtime";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiApplication } from "./index.js";
import { registerEncounterSessionRoutes } from "./routes/encounter-session-routes.js";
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

  it("unknown movement ref is 404", async () => {
    const response = await app.request(`/sessions/${sessionStationRunId}/actor-movements/mv_nope`);
    expect(response.status).toBe(404);
  });
});
