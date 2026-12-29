/**
 * Learner interruption through the plain HTTP route: with the live-voice
 * setting on, a learner who starts speaking during the patient's frozen turn
 * cuts that turn off in the exam record at the press second, keeping only the
 * words delivered before the cut; a repeat press replays the same record; with
 * the setting off (typed exams) the route does not exist; a stale turn id and
 * a turn that was never frozen are refused.
 */
import {
  ApiApplication,
  registerEncounterSessionRoutes,
  registerSessionRoutes,
} from "@openclinxr/rest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ONSET = "When did the chest pressure start?";
const SCRIPTED_LINE = "It started on the stairs, a heavy pressure right in the middle of my chest.";
const ACTOR_ID = "patient_robert_hayes_v1";

function composeApp(liveVoiceInterruption: boolean) {
  return ApiApplication.create()
    .withContext(undefined, {}, { auth: { allowDevDefaultIdentity: true }, scriptedReplies: true, liveVoiceInterruption })
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerSessionRoutes(app, ctx);
      registerEncounterSessionRoutes(app, ctx);
    })
    .build().app;
}

type ActorResponseBody = {
  actorTurnPlan?: { turnId?: string; spokenText?: string };
};

type InterruptBody = {
  outcome?: string;
  duplicate?: boolean;
  turnId?: string;
  atSecond?: number;
  clockMs?: number;
  truncatedSpokenText?: string;
  deliveredAudioChunkCount?: number;
  actorTurnExecution?: { interruption?: { kind?: string } };
  cancelledModalities?: string[];
  error?: string;
};

describe("actor turn interruption (live voice)", () => {
  beforeEach(() => {
    delete process.env["OPENROUTER_API_KEY"];
    delete process.env["DEEPSEEK_API_KEY"];
    delete process.env["OPENCLINXR_LOCAL_LLAMA_BASE_URL"];
    delete process.env["OPENCLINXR_VOICE_PROVIDER"];
  });

  afterEach(() => {
    delete process.env["OPENCLINXR_VOICE_PROVIDER"];
  });

  async function startEdSession(app: ReturnType<typeof composeApp>): Promise<string> {
    const session = await app.request("/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        learnerId: "learner_interrupt_001",
        consentAccepted: true,
        scenarioId: "ed_chest_pain_priority_v1",
      }),
    });
    expect(session.status).toBe(201);
    const stationRunId = ((await session.json()) as { stationRunId: string }).stationRunId;
    const encounter = await app.request(`/sessions/${stationRunId}/start-encounter`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ atSecond: 0 }),
    });
    expect(encounter.status).toBe(200);
    return stationRunId;
  }

  async function ask(app: ReturnType<typeof composeApp>, stationRunId: string): Promise<ActorResponseBody> {
    const response = await app.request(`/sessions/${stationRunId}/actor-response`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        actorId: ACTOR_ID,
        learnerUtterance: ONSET,
        atSecond: 10,
        traceContextTags: ["history_opqrst"],
      }),
    });
    expect(response.status).toBe(201);
    return (await response.json()) as ActorResponseBody;
  }

  async function interrupt(
    app: ReturnType<typeof composeApp>,
    stationRunId: string,
    body: Record<string, unknown>,
  ): Promise<{ status: number; body: InterruptBody }> {
    const response = await app.request(`/sessions/${stationRunId}/actor-turn-interruption`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as InterruptBody };
  }

  it("cuts the frozen turn off at the press second and keeps only what was said", async () => {
    const app = composeApp(true);
    const stationRunId = await startEdSession(app);
    const asked = await ask(app, stationRunId);
    expect(asked.actorTurnPlan?.spokenText).toBe(SCRIPTED_LINE);

    const { status, body } = await interrupt(app, stationRunId, {
      actorId: ACTOR_ID,
      atSecond: 12,
      elapsedMsInTurn: 1500,
      turnId: asked.actorTurnPlan?.turnId,
      learnerUtterance: "Where exactly?",
    });

    expect(status).toBe(201);
    expect(body.outcome).toBe("actor_turn_interrupted");
    expect(body.duplicate).toBe(false);
    expect(body.turnId).toBe(asked.actorTurnPlan?.turnId);
    expect(body.atSecond).toBe(12);
    expect(body.clockMs).toBe(12_000);
    expect(body.actorTurnExecution?.interruption?.kind).toBe("truncated");
    expect(body.cancelledModalities).toEqual(["audio", "viseme", "gaze", "posture", "affect"]);
    expect(SCRIPTED_LINE.startsWith(body.truncatedSpokenText ?? "")).toBe(true);
    expect(body.truncatedSpokenText).not.toBe(SCRIPTED_LINE);
    expect(body.deliveredAudioChunkCount).toBeGreaterThan(0);
    expect(body.truncatedSpokenText).toBe(
      SCRIPTED_LINE.split(" ").slice(0, body.deliveredAudioChunkCount).join(" "),
    );

    const replay = await interrupt(app, stationRunId, {
      actorId: ACTOR_ID,
      atSecond: 12,
      elapsedMsInTurn: 1500,
      turnId: asked.actorTurnPlan?.turnId,
      learnerUtterance: "Where exactly?",
    });
    expect(replay.status).toBe(201);
    expect(replay.body.duplicate).toBe(true);
    expect(replay.body.outcome).toBe("duplicate_interruption");
    expect(replay.body.truncatedSpokenText).toBe(body.truncatedSpokenText);
  });

  it("does not exist when the live voice setting is off", async () => {
    const app = composeApp(false);
    const stationRunId = await startEdSession(app);
    await ask(app, stationRunId);

    const { status, body } = await interrupt(app, stationRunId, {
      actorId: ACTOR_ID,
      atSecond: 12,
      elapsedMsInTurn: 1500,
    });

    expect(status).toBe(404);
    expect(body.error).toBe("live_voice_interruption_disabled");
  });

  it("refuses a stale turn id without cutting the frozen turn", async () => {
    const app = composeApp(true);
    const stationRunId = await startEdSession(app);
    await ask(app, stationRunId);

    const { status, body } = await interrupt(app, stationRunId, {
      actorId: ACTOR_ID,
      atSecond: 12,
      elapsedMsInTurn: 1500,
      turnId: "turn_maya_wob_000",
    });

    expect(status).toBe(400);
    expect(body.error).toBe("station_command_invalid");

    const after = await interrupt(app, stationRunId, {
      actorId: ACTOR_ID,
      atSecond: 13,
      elapsedMsInTurn: 1500,
    });
    expect(after.status).toBe(201);
    expect(after.body.outcome).toBe("actor_turn_interrupted");
  });

  it("refuses when no actor turn was frozen in this session", async () => {
    const app = composeApp(true);
    const stationRunId = await startEdSession(app);

    const { status, body } = await interrupt(app, stationRunId, {
      actorId: ACTOR_ID,
      atSecond: 12,
      elapsedMsInTurn: 1500,
    });

    expect(status).toBe(400);
    expect(body.error).toBe("actor_not_found");
  });
});
