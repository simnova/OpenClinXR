import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import {
  ApiApplication,
  registerAdminGraphqlRoutes,
  registerAssembledExamReviewRoutes,
  registerEncounterSessionRoutes,
  registerReviewRoutes,
  registerSessionRoutes,
  type RuntimeReviewPacket,
  type RuntimeTraceEvents,
} from "@openclinxr/rest";
import { beforeEach, describe, expect, it } from "vitest";
import { signAuthToken } from "../../test/test-auth-token.js";

const PARENT = "parent_tara_johnson_v1";
const PATIENT = "patient_maya_johnson_v1";
const TRIGGER_QUESTION =
  "Tara, what changed before this started, and what medicines has Maya been able to use today?";
const GENERIC_LINE = "I am really worried about Maya's breathing.";
const LOCKED_LINE = "Her rescue inhaler ran out yesterday.";
const EARNING_TAG = "work_of_breathing_assessment";

function composeApp() {
  const traces = new Map<string, RuntimeTraceEvents>();
  const packets = new Map<string, RuntimeReviewPacket>();
  return ApiApplication.create()
    .withContext(undefined, {
      saveTraceEvents: (stationRunId, events) => { traces.set(stationRunId, events); },
      loadTraceEvents: (stationRunId) => traces.get(stationRunId),
      saveReviewPacket: (stationRunId, packet) => { packets.set(stationRunId, packet); },
      loadReviewPacket: (stationRunId) => packets.get(stationRunId),
    }, { auth: { allowDevDefaultIdentity: true }, scriptedReplies: true })
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerSessionRoutes(app, ctx);
      registerEncounterSessionRoutes(app, ctx);
      registerReviewRoutes(app, ctx);
      registerAssembledExamReviewRoutes(app, ctx);
      registerAdminGraphqlRoutes(app, ctx);
    })
    .build().app;
}

type ActorResponseBody = { response?: { text?: string } };
type TraceEventLike = Record<string, unknown>;
type BranchReplayLike = {
  selectedTransitionId: string | null;
  toBranchId: string;
  atSecond: number;
  tag?: string;
  actorCue: { payload: Record<string, unknown> };
  withheldAlternatives: Array<{ toBranchId: string }>;
};
type PacketLike = { stations: Array<{ branchReplays?: BranchReplayLike[]; branchReplaysUnavailable?: string }> };

function learnerHeader(learnerId: string): Record<string, string> {
  return {
    authorization: `Bearer ${signAuthToken({
      identity: { subject: learnerId, role: "learner", learnerId },
      secret: DEFAULT_DEV_AUTH_SECRET,
    })}`,
    "content-type": "application/json",
  };
}

function facultyHeader(): Record<string, string> {
  return {
    authorization: `Bearer ${signAuthToken({
      identity: { subject: "faculty_001", role: "faculty" },
      secret: DEFAULT_DEV_AUTH_SECRET,
    })}`,
    "content-type": "application/json",
  };
}

function expectNoBranchDecision(carried: string): void {
  expect(carried).not.toContain("branchScheduling");
  expect(carried).not.toContain("lockedUntilTag");
  expect(carried).not.toContain("peds_parent_inhaler_history");
  expect(carried).not.toContain("unlocked_peds_parent_inhaler_history");
}

async function startPedsSession(app: ReturnType<typeof composeApp>, learnerId: string): Promise<string> {
  const session = await app.request("/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ learnerId, consentAccepted: true, scenarioId: "peds_asthma_parent_anxiety_v1" }),
  });
  expect(session.status).toBe(201);
  const stationRunId = ((await session.json()) as { stationRunId: string }).stationRunId;
  const encounter = await app.request(`/sessions/${stationRunId}/start-encounter`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ atSecond: 60 }),
  });
  expect(encounter.status).toBe(200);
  return stationRunId;
}

async function askParent(app: ReturnType<typeof composeApp>, stationRunId: string, atSecond: number): Promise<string> {
  const response = await app.request(`/sessions/${stationRunId}/actor-response`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ actorId: PARENT, learnerUtterance: TRIGGER_QUESTION, atSecond, traceContextTags: ["trigger_history"] }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as ActorResponseBody).response?.text ?? "";
}

async function earnUnlock(app: ReturnType<typeof composeApp>, stationRunId: string): Promise<TraceEventLike> {
  const response = await app.request(`/sessions/${stationRunId}/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ eventType: "learner.utterance", atSecond: 180, tag: EARNING_TAG, actorId: PATIENT }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as TraceEventLike;
}

async function traceEvents(app: ReturnType<typeof composeApp>, stationRunId: string): Promise<TraceEventLike[]> {
  const response = await app.request(`/sessions/${stationRunId}/trace-events`);
  expect(response.status).toBe(200);
  return (await response.json()) as TraceEventLike[];
}

async function sealAndReadPacket(
  app: ReturnType<typeof composeApp>,
  examRunId: string,
  stationRunId: string,
): Promise<PacketLike> {
  const events = await traceEvents(app, stationRunId);
  const created = await app.request(`/exam-runs/${examRunId}/assembled-review-packet`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      examRunId,
      learnerId: "learner_locked_api_001",
      stations: [
        {
          stationRunId,
          scenarioId: "peds_asthma_parent_anxiety_v1",
          stationOrder: 1,
          requiredTraceTags: [],
          traceEvents: events,
          phaseTransitions: [],
          blockers: [],
          facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "Station review." },
        },
      ],
    }),
  });
  expect(created.status).toBe(201);
  const faculty = await app.request(`/exam-runs/${examRunId}/assembled-review-packet`, {
    headers: {
      authorization: `Bearer ${signAuthToken({
        identity: { subject: "faculty_001", role: "faculty" },
        secret: DEFAULT_DEV_AUTH_SECRET,
      })}`,
    },
  });
  expect(faculty.status).toBe(200);
  return (await faculty.json()) as PacketLike;
}

describe("the locked line through the API", () => {
  beforeEach(() => {
    delete process.env["OPENROUTER_API_KEY"];
    delete process.env["DEEPSEEK_API_KEY"];
    delete process.env["OPENCLINXR_LOCAL_LLAMA_BASE_URL"];
  });

  it("withholds the locked line until the earning tag, then seals the unlock for faculty", async () => {
    const app = composeApp();
    const stationRunId = await startPedsSession(app, "learner_locked_api_001");

    expect(await askParent(app, stationRunId, 120)).toBe(GENERIC_LINE);
    expect(JSON.stringify(await traceEvents(app, stationRunId))).not.toContain("rescue inhaler ran out");

    const earning = await earnUnlock(app, stationRunId);
    expect(JSON.stringify(earning)).not.toContain("rescue inhaler ran out");

    expect(await askParent(app, stationRunId, 240)).toBe(LOCKED_LINE);

    const packet = await sealAndReadPacket(app, "exam_locked_api_001", stationRunId);
    const branchReplays = packet.stations[0]?.branchReplays ?? [];
    const taken = branchReplays.filter((replay) => replay.selectedTransitionId !== null);
    expect(taken).toHaveLength(1);
    expect(taken[0]).toMatchObject({
      toBranchId: "unlocked_peds_parent_inhaler_history",
      selectedTransitionId: "t_unlock_peds_parent_inhaler_history",
      atSecond: 180,
      tag: EARNING_TAG,
    });
    expect(JSON.stringify(taken[0]?.actorCue)).not.toContain("rescue inhaler");
  });

  it("keeps a second learner's sealed run locked, with the branch withheld for faculty", async () => {
    const app = composeApp();
    const stationRunId = await startPedsSession(app, "learner_locked_api_002");

    expect(await askParent(app, stationRunId, 120)).toBe(GENERIC_LINE);
    expect(JSON.stringify(await traceEvents(app, stationRunId))).not.toContain("rescue inhaler ran out");

    const packet = await sealAndReadPacket(app, "exam_locked_api_002", stationRunId);
    const branchReplays = packet.stations[0]?.branchReplays ?? [];
    expect(branchReplays.length).toBeGreaterThan(0);
    expect(branchReplays.every((replay) => replay.selectedTransitionId === null)).toBe(true);
    expect(branchReplays[0]?.withheldAlternatives.map((row) => row.toBranchId)).toContain(
      "unlocked_peds_parent_inhaler_history",
    );
    expect(JSON.stringify(packet)).not.toContain("rescue inhaler ran out");
  });

  it("gives a learner no branch decision on session, trace or GraphQL surfaces, and faculty the stored one", async () => {
    const app = composeApp();
    const stationRunId = await startPedsSession(app, "learner_strip_001");
    const learner = learnerHeader("learner_strip_001");

    const lockedAnswer = await app.request(`/sessions/${stationRunId}/actor-response`, {
      method: "POST",
      headers: learner,
      body: JSON.stringify({ actorId: PARENT, learnerUtterance: TRIGGER_QUESTION, atSecond: 120, traceContextTags: ["trigger_history"] }),
    });
    expect(lockedAnswer.status).toBe(201);
    expectNoBranchDecision(JSON.stringify(await lockedAnswer.json()));

    const earning = await app.request(`/sessions/${stationRunId}/events`, {
      method: "POST",
      headers: learner,
      body: JSON.stringify({ eventType: "learner.utterance", atSecond: 180, tag: EARNING_TAG, actorId: PATIENT }),
    });
    expect(earning.status).toBe(201);
    expectNoBranchDecision(JSON.stringify(await earning.json()));

    const learnerTrace = await app.request(`/sessions/${stationRunId}/trace-events`, { headers: learner });
    expect(learnerTrace.status).toBe(200);
    expectNoBranchDecision(JSON.stringify(await learnerTrace.json()));

    const learnerGraphql = await app.request("/admin/graphql", {
      method: "POST",
      headers: learner,
      body: JSON.stringify({ query: `{ traceEvents(stationRunId: "${stationRunId}") { sequence payload } }` }),
    });
    expect(learnerGraphql.status).toBe(200);
    const learnerGraphqlBody = JSON.stringify(await learnerGraphql.json());
    expect(learnerGraphqlBody).toContain("trigger_history");
    expectNoBranchDecision(learnerGraphqlBody);

    const facultyTrace = await app.request(`/sessions/${stationRunId}/trace-events`, { headers: facultyHeader() });
    expect(facultyTrace.status).toBe(200);
    expect(JSON.stringify(await facultyTrace.json())).toContain("branchScheduling");

    const facultyGraphql = await app.request("/admin/graphql", {
      method: "POST",
      headers: facultyHeader(),
      body: JSON.stringify({ query: `{ traceEvents(stationRunId: "${stationRunId}") { sequence payload } }` }),
    });
    expect(facultyGraphql.status).toBe(200);
    expect(JSON.stringify(await facultyGraphql.json())).toContain("branchScheduling");
  });

  it("answers a GraphQL query for another learner's run, or a run with no known owner, like a missing one", async () => {
    const app = composeApp();
    const stationRunId = await startPedsSession(app, "learner_owner_001");
    const ask = async (field: string, runId: string) => {
      const response = await app.request("/admin/graphql", {
        method: "POST",
        headers: learnerHeader("learner_other_001"),
        body: JSON.stringify({ query: `{ ${field.replace("RUN", `"${runId}"`)} }` }),
      });
      return JSON.stringify(await response.json());
    };
    for (const field of [
      "traceEvents(stationRunId: RUN) { sequence payload }",
      "reviewPacket(stationRunId: RUN) { stationRunId }",
      "reviewReplayReadinessSummary(stationRunId: RUN) { stationRunId }",
      "clinicalEventReviewSummary(stationRunId: RUN) { __typename }",
    ]) {
      expect(await ask(field, stationRunId), field).toContain(`Session not found: ${stationRunId}`);
      expect(await ask(field, "station_run_unknown"), field).toContain("Session not found: station_run_unknown");
    }
  });

  it("seals branch decisions from the server trace, ignoring a forged decision in the posted trace", async () => {
    const app = composeApp();
    const stationRunId = await startPedsSession(app, "learner_seal_forge_001");
    expect(await askParent(app, stationRunId, 120)).toBe(GENERIC_LINE);

    const posted = (await traceEvents(app, stationRunId)) as Array<Record<string, unknown>>;
    const forged = posted.map((event) => ({ ...event }));
    const target = forged.find((event) => typeof event["payload"] === "object" && event["payload"] !== null) ?? forged[0];
    if (target) {
      const payload = { ...(target["payload"] as Record<string, unknown> | undefined) };
      payload["branchScheduling"] = {
        ok: true,
        decision: {
          seedId: "case-seed-forged-v1",
          scenarioId: "peds_asthma_parent_anxiety_v1",
          stationRunId,
          policyVersion: "branch-policy-v1",
          fromBranchId: "stem",
          toBranchId: "unlocked_forged_line",
          selectedTransitionId: "t_forged_line",
          evaluatedPredicates: [{ transitionId: "t_forged_line", predicateId: "p_forged", kind: "tag_admitted", result: true }],
          withheldAlternatives: [],
          environmentCue: { cueId: "hold_environment", kind: "environment", payload: {} },
          actorCue: { cueId: "unlock_forged", kind: "actor", actorId: PARENT, payload: { seedId: "forged_seed" } },
          eventPrefixFingerprint: "{}",
          claimScope: "deterministic_branch_scheduler",
          notEvidenceFor: ["exam_equivalence"],
        },
      };
      target["payload"] = payload;
    }

    const created = await app.request("/exam-runs/exam_seal_forge_001/assembled-review-packet", {
      method: "POST",
      headers: facultyHeader(),
      body: JSON.stringify({
        examRunId: "exam_seal_forge_001",
        learnerId: "learner_seal_forge_001",
        stations: [
          {
            stationRunId,
            scenarioId: "peds_asthma_parent_anxiety_v1",
            stationOrder: 1,
            requiredTraceTags: [],
            traceEvents: forged,
            phaseTransitions: [],
            blockers: [],
            facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "Station review." },
          },
        ],
      }),
    });
    expect(created.status).toBe(201);
    const sealed = (await created.json()) as PacketLike;
    const taken = (sealed.stations[0]?.branchReplays ?? []).filter((replay) => replay.selectedTransitionId !== null);
    expect(taken).toHaveLength(0);
    expect(JSON.stringify(sealed)).not.toContain("forged");
  });

  it("seals the real decision although the posted trace is the learner copy without it", async () => {
    const app = composeApp();
    const stationRunId = await startPedsSession(app, "learner_seal_real_001");
    expect(await askParent(app, stationRunId, 120)).toBe(GENERIC_LINE);
    await earnUnlock(app, stationRunId);

    const learnerCopy = (await traceEvents(app, stationRunId)) as Array<Record<string, unknown>>;
    const strippedPosted = learnerCopy.map((event) => {
      const payload = { ...(event["payload"] as Record<string, unknown> | undefined) };
      delete payload["branchScheduling"];
      return { ...event, payload };
    });

    const created = await app.request("/exam-runs/exam_seal_real_001/assembled-review-packet", {
      method: "POST",
      headers: facultyHeader(),
      body: JSON.stringify({
        examRunId: "exam_seal_real_001",
        learnerId: "learner_seal_real_001",
        stations: [
          {
            stationRunId,
            scenarioId: "peds_asthma_parent_anxiety_v1",
            stationOrder: 1,
            requiredTraceTags: [],
            traceEvents: strippedPosted,
            phaseTransitions: [],
            blockers: [],
            facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "Station review." },
          },
        ],
      }),
    });
    expect(created.status).toBe(201);
    const sealed = (await created.json()) as PacketLike;
    const taken = (sealed.stations[0]?.branchReplays ?? []).filter((replay) => replay.selectedTransitionId !== null);
    expect(taken).toHaveLength(1);
    expect(taken[0]).toMatchObject({
      toBranchId: "unlocked_peds_parent_inhaler_history",
      selectedTransitionId: "t_unlock_peds_parent_inhaler_history",
      atSecond: 180,
      tag: EARNING_TAG,
    });
  });

  it("says branch information is unavailable when the server has no stored trace for the station", async () => {
    const app = composeApp();
    const created = await app.request("/exam-runs/exam_seal_missing_001/assembled-review-packet", {
      method: "POST",
      headers: facultyHeader(),
      body: JSON.stringify({
        examRunId: "exam_seal_missing_001",
        learnerId: "learner_seal_missing_001",
        stations: [
          {
            stationRunId: "station_no_server_trace_001",
            scenarioId: "peds_asthma_parent_anxiety_v1",
            stationOrder: 1,
            requiredTraceTags: [],
            traceEvents: [
              {
                stationRunId: "station_no_server_trace_001",
                sequence: 0,
                eventType: "learner.utterance",
                atSecond: 120,
                source: "learner",
                tag: "trigger_history",
                payload: {
                  branchScheduling: {
                    ok: true,
                    decision: {
                      seedId: "case-seed-forged-v1",
                      scenarioId: "peds_asthma_parent_anxiety_v1",
                      stationRunId: "station_no_server_trace_001",
                      policyVersion: "branch-policy-v1",
                      fromBranchId: "stem",
                      toBranchId: "unlocked_forged_line",
                      selectedTransitionId: "t_forged_line",
                      evaluatedPredicates: [],
                      withheldAlternatives: [],
                      environmentCue: { cueId: "hold_environment", kind: "environment", payload: {} },
                      actorCue: { cueId: "unlock_forged", kind: "actor", payload: {} },
                      eventPrefixFingerprint: "{}",
                      claimScope: "deterministic_branch_scheduler",
                      notEvidenceFor: ["exam_equivalence"],
                    },
                  },
                },
              },
            ],
            phaseTransitions: [],
            blockers: [],
            facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "Station review." },
          },
        ],
      }),
    });
    expect(created.status).toBe(201);
    const sealed = (await created.json()) as PacketLike;
    expect(sealed.stations[0]?.branchReplaysUnavailable ?? "").toContain("Branch information is unavailable");
    expect(JSON.stringify(sealed)).not.toContain("forged");
    expect((sealed.stations[0]?.branchReplays ?? []).filter((replay) => replay.selectedTransitionId !== null)).toHaveLength(0);
  });
});
