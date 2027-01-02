import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { createExamStationRunQueue, selectExamStationScenarios, type ExamBlueprint } from "@openclinxr/exam-assembly";
import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import { signAuthToken } from "../../test/test-auth-token.js";
import { ApiApplication, registerExamRoutes, type ApiPersistenceSink } from "@openclinxr/rest";
import { routeById } from "@openclinxr/rest/route-catalog";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import type { Scenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";

const QUEUE_PATH = routeById("step2cs-seed-station-run-queue").path;

type QueueStation = {
  stationOrder: number;
  scenarioId: string | null;
  coverageFacts?: {
    environmentId: string | null;
    safetyCriticalTraceTags: string[];
    requiredTraceTags: string[];
    actorRoles: string[];
  } | null;
};

function compose(persistence: ApiPersistenceSink) {
  return ApiApplication.create()
    .withContext(undefined, persistence)
    .withCoreMiddleware()
    .withRoutes(registerExamRoutes)
    .build();
}

async function stationQueue(persistence: ApiPersistenceSink): Promise<QueueStation[]> {
  const composed = compose(persistence);
  const response = await composed.app.request(QUEUE_PATH);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { stationQueue: QueueStation[] };
  return body.stationQueue;
}

describe("GET station run queue coverage facts", () => {
  it("carries the shipped station 1 case's own facts, copied from its record", async () => {
    const stations = await stationQueue({});

    expect(stations[0]?.scenarioId).toBe(edChestPainScenario.scenarioId);
    expect(stations[0]?.coverageFacts).toEqual({
      environmentId: edChestPainScenario.environment?.environmentId,
      safetyCriticalTraceTags: edChestPainScenario.governance.safetyCriticalTraceTags,
      requiredTraceTags: edChestPainScenario.requiredTraceTags,
      actorRoles: ["patient", "family", "nurse"],
    });
  });

  it("does not offer a retired built-in case in the station queue", async () => {
    const retiredBuiltIn: Scenario = { ...edChestPainScenario, status: "retired" };
    const stations = await stationQueue({ listAuthoredScenarios: () => [retiredBuiltIn] });
    expect(stations.map((station) => station.scenarioId)).not.toContain(edChestPainScenario.scenarioId);
  });

  it("refuses facts for a draft authored case and invents no setting for an approved case without one", async () => {
    const draftCase: Scenario = {
      ...edChestPainScenario,
      scenarioId: "draft_facts_case_v1",
      status: "draft",
    };
    const { environment: omittedEnvironment, ...approvedWithoutSetting } = edChestPainScenario;
    void omittedEnvironment;
    const stations = await stationQueue({
      listAuthoredScenarios: () => [draftCase, approvedWithoutSetting],
    });

    expect(stations.map((station) => station.scenarioId)).not.toContain("draft_facts_case_v1");
    expect(stations[0]?.scenarioId).toBe(edChestPainScenario.scenarioId);
    expect(stations[0]?.coverageFacts?.environmentId).toBeNull();
    expect(stations[0]?.coverageFacts?.safetyCriticalTraceTags).toEqual(
      edChestPainScenario.governance.safetyCriticalTraceTags,
    );
  });
});

it("keeps the selected cases and activation blockers in blueprint order for live and saved queues", async () => {
  const saved: unknown[] = [];
  const { app } = compose({
    saveStationRunQueueSnapshot: (record) => {
      saved.push(record);
    },
  });
  const blueprintResponse = await app.request(routeById("step2cs-seed-exam-blueprint").path);
  expect(blueprintResponse.status).toBe(200);
  const blueprint = (await blueprintResponse.json()) as ExamBlueprint;
  const selected = selectExamStationScenarios(scenarioBank);
  const leftOut = scenarioBank.filter((scenario) => !selected.includes(scenario));
  expect(leftOut.length).toBeGreaterThan(0);
  const expected = createExamStationRunQueue(blueprint, [...selected, ...leftOut]);
  expect(expected.stationQueue.map((station) => station.scenarioId)).toEqual(selected.map((scenario) => scenario.scenarioId));
  expect(expected.coverage?.picked.stationCount).toBe(selected.length);
  expect(expected.coverage?.library.stationCount).toBe(scenarioBank.length);

  const live = await app.request(QUEUE_PATH);
  expect(live.status).toBe(200);
  expect(await live.json()).toEqual(expected);

  const faculty = signAuthToken({ identity: { subject: "faculty_1", role: "faculty" }, secret: DEFAULT_DEV_AUTH_SECRET });
  const response = await app.request(routeById("create-step2cs-seed-station-run-queue-snapshot").path, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${faculty}` },
    body: "{}",
  });
  expect(response.status).toBe(201);
  const snapshot = await response.json();
  expect(snapshot).toMatchObject({ queue: expected });
  expect(saved).toEqual([snapshot]);
});
