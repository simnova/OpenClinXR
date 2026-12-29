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
