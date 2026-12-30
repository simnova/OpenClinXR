import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { createDefaultScenarioRuntime } from "@openclinxr/scenario-runtime";
import type { TraceEvent } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import { ApiApplication } from "@openclinxr/rest";
import type { ApiPersistenceSink, RuntimeReviewPacket, RuntimeTraceEvents } from "@openclinxr/rest";
import { registerReviewRoutes } from "@openclinxr/rest";
import { registerSessionRoutes } from "@openclinxr/rest";
import { signAuthToken } from "../../test/test-auth-token.js";

function compose(persistence: ApiPersistenceSink = {}) {
  return ApiApplication.create()
    .withContext(createDefaultScenarioRuntime(), persistence)
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerSessionRoutes(app, ctx);
      registerReviewRoutes(app, ctx);
    })
    .build().app;
}

async function startSession(app: ReturnType<typeof compose>, scenarioId?: string): Promise<string> {
  const response = await app.request("/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ learnerId: "review-route-test", consentAccepted: true, ...(scenarioId ? { scenarioId } : {}) }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { stationRunId: string }).stationRunId;
}

function authHeader(identity: { subject: string; role: "learner" | "faculty" | "admin"; learnerId?: string }): Record<string, string> {
  return {
    authorization: `Bearer ${signAuthToken({ identity, secret: DEFAULT_DEV_AUTH_SECRET })}`,
  };
}

function branchDecisionTraceEvent(): TraceEvent {
  return {
    stationRunId: "run_branch_001",
    sequence: 3,
    eventType: "learner.hypothesis",
    occurredAt: "2026-05-04T10:00:00.000Z",
    atSecond: 42,
    source: "learner",
    payload: {
      branchScheduling: {
        ok: true,
        decision: {
          seedId: "case-seed-ed-chest-pain-v1",
          scenarioId: "ed_chest_pain_priority_v1",
          stationRunId: "run_branch_001",
          policyVersion: "branch-policy-v1",
          fromBranchId: "stem",
          toBranchId: "acs_workup",
          selectedTransitionId: "t_acs_workup",
          evaluatedPredicates: [
            { transitionId: "t_acs_workup", predicateId: "p_ecg", kind: "tag_admitted", result: true },
          ],
          withheldAlternatives: [
            {
              transitionId: "t_watchful",
              toBranchId: "watchful_waiting",
              hiddenFromLearner: true,
              matched: false,
              reason: "predicates_unsatisfied",
            },
          ],
          environmentCue: { cueId: "monitor_on", kind: "environment", payload: { prop: "cardiac_monitor" } },
          actorCue: { cueId: "hold_actor", kind: "actor", payload: {} },
          eventPrefixFingerprint: '{"seedId":"case-seed-ed-chest-pain-v1"}',
          claimScope: "deterministic_branch_scheduler",
          notEvidenceFor: ["exam_equivalence"],
        },
      },
    },
  };
}

describe("review routes", () => {
  it("exports packet and trace for a session started with an explicit scenario", async () => {
    const app = compose();
    const stationRunId = await startSession(app, "peds_asthma_parent_anxiety_v1");

    const [packet, trace] = await Promise.all([
      app.request(`/sessions/${stationRunId}/review-packet`),
      app.request(`/sessions/${stationRunId}/trace-events`),
    ]);

    expect(packet.status).toBe(200);
    expect(trace.status).toBe(200);
  });

  it("loads persisted packet and trace when a fresh app has no live session", async () => {
    const packets = new Map<string, RuntimeReviewPacket>();
    const traces = new Map<string, RuntimeTraceEvents>();
    const sink: ApiPersistenceSink = {
      saveReviewPacket: (sinkRunId, packet) => {
        packets.set(sinkRunId, packet);
      },
      loadReviewPacket: (sinkRunId) => packets.get(sinkRunId),
      saveTraceEvents: (sinkRunId, events) => {
        traces.set(sinkRunId, events);
      },
      loadTraceEvents: (sinkRunId) => traces.get(sinkRunId),
    };
    const liveApp = compose(sink);
    const stationRunId = await startSession(liveApp);
    const livePacketResponse = await liveApp.request(`/sessions/${stationRunId}/review-packet`);
    const liveTraceResponse = await liveApp.request(`/sessions/${stationRunId}/trace-events`);
    const livePacket = await livePacketResponse.json();
    const liveTrace = await liveTraceResponse.json();

    const restartedApp = compose(sink);
    const restartedPacketResponse = await restartedApp.request(`/sessions/${stationRunId}/review-packet`);
    const restartedTraceResponse = await restartedApp.request(`/sessions/${stationRunId}/trace-events`);

    expect(restartedPacketResponse.status).toBe(200);
    expect(await restartedPacketResponse.json()).toEqual(livePacket);
    expect(restartedTraceResponse.status).toBe(200);
    expect(await restartedTraceResponse.json()).toEqual(liveTrace);
  });

  it("keeps a saved run to its own learner and to faculty after a server restart", async () => {
    const packets = new Map<string, RuntimeReviewPacket>();
    const traces = new Map<string, RuntimeTraceEvents>();
    const sink: ApiPersistenceSink = {
      saveReviewPacket: (runId, packet) => { packets.set(runId, packet); },
      loadReviewPacket: (runId) => packets.get(runId),
      saveTraceEvents: (runId, events) => { traces.set(runId, events); },
      loadTraceEvents: (runId) => traces.get(runId),
    };
    const learner = (id: string) => authHeader({ subject: id, role: "learner", learnerId: id });
    const live = compose(sink);
    const stationRunId = await startSession(live, "peds_asthma_parent_anxiety_v1");
    const routes = ["review-packet", "trace-events", "review-replay-readiness"];
    const statuses = async (app: ReturnType<typeof compose>, headers: Record<string, string>, runId = stationRunId) =>
      Promise.all(routes.map(async (route) => (await app.request(`/sessions/${runId}/${route}`, { headers })).status));

    expect(await statuses(live, learner("someone-else"))).toEqual([403, 403, 403]);
    expect(await statuses(live, learner("review-route-test"))).toEqual([200, 200, 200]);

    const restarted = compose(sink);
    expect(await statuses(restarted, learner("review-route-test"))).toEqual([200, 200, 200]);
    expect(await statuses(restarted, authHeader({ subject: "faculty_1", role: "faculty" }))).toEqual([200, 200, 200]);
    for (const other of ["someone-else", "test", "route-test"]) {
      expect(await statuses(restarted, learner(other)), other).toEqual([403, 403, 403]);
    }
    const longer = "run_peds_asthma_parent_anxiety_v1_ann_lee";
    traces.set(longer, traces.get(stationRunId) ?? []);
    expect((await restarted.request(`/sessions/${longer}/trace-events`, { headers: learner("lee") })).status).toBe(403);
    expect((await restarted.request(`/sessions/${longer}/trace-events`, { headers: learner("ann_lee") })).status).toBe(200);
  });

  it("serves stored branch decisions to faculty only, with withheld alternatives hidden from learners", async () => {
    const traces = new Map<string, RuntimeTraceEvents>([
      ["run_branch_001", [branchDecisionTraceEvent()]],
    ]);
    const sink: ApiPersistenceSink = {
      loadTraceEvents: (sinkRunId) => traces.get(sinkRunId),
    };
    const app = compose(sink);

    const faculty = await app.request("/sessions/run_branch_001/branch-replay");
    expect(faculty.status).toBe(200);
    const facultyBody = await faculty.json() as {
      stationRunId: string;
      branchReplays: Array<{
        toBranchId: string;
        selectedTransitionId: string | null;
        withheldAlternatives: Array<{ transitionId: string; toBranchId: string; hiddenFromLearner: boolean }>;
        claimScope: string;
      }>;
    };
    expect(facultyBody.stationRunId).toBe("run_branch_001");
    expect(facultyBody.branchReplays).toHaveLength(1);
    expect(facultyBody.branchReplays[0]?.toBranchId).toBe("acs_workup");
    expect(facultyBody.branchReplays[0]?.selectedTransitionId).toBe("t_acs_workup");
    expect(facultyBody.branchReplays[0]?.withheldAlternatives).toEqual([
      expect.objectContaining({ transitionId: "t_watchful", toBranchId: "watchful_waiting", hiddenFromLearner: true }),
    ]);
    expect(facultyBody.branchReplays[0]?.claimScope).toBe("faculty_branch_replay_not_score_use");

    const learner = await app.request("/sessions/run_branch_001/branch-replay", {
      headers: authHeader({ subject: "learner_branch_001", role: "learner", learnerId: "learner_branch_001" }),
    });
    expect(learner.status).toBe(403);
    const learnerBody = await learner.json();
    expect(learnerBody).toMatchObject({ error: "forbidden", reason: "faculty_role_required" });
    expect(JSON.stringify(learnerBody)).not.toContain("t_watchful");
    expect(JSON.stringify(learnerBody)).not.toContain("watchful_waiting");
  });
});
