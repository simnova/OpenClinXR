import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import type { Scenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import { buildExamAssemblyScenarioPool } from "@rest-lib/exam-assembly";

function poolWith(stored: Scenario[]) {
  return buildExamAssemblyScenarioPool({
    listAuthoredScenarios: async () => stored,
    listScenarioReviewDecisions: async () => [],
  });
}

function versionsOf(pool: Scenario[], scenarioId: string): number[] {
  return pool.filter((scenario) => scenario.scenarioId === scenarioId).map((scenario) => scenario.version);
}

describe("exam assembly pool and retired cases", () => {
  it("offers the built-in case when nothing is stored for it", async () => {
    const pool = await poolWith([]);
    expect(versionsOf(pool, edChestPainScenario.scenarioId)).toEqual([edChestPainScenario.version]);
  });

  it("a stored retired version at the built-in version keeps the built-in case out of the pool", async () => {
    const retired: Scenario = { ...edChestPainScenario, status: "retired" };
    const pool = await poolWith([retired]);
    expect(versionsOf(pool, edChestPainScenario.scenarioId)).toEqual([]);
  });

  it("a stored retired version above the built-in version keeps the built-in case out of the pool", async () => {
    const retired: Scenario = { ...edChestPainScenario, version: 2, status: "retired" };
    const pool = await poolWith([retired]);
    expect(versionsOf(pool, edChestPainScenario.scenarioId)).toEqual([]);
  });

  it("a newer approved version is offered instead of the retired built-in case", async () => {
    const retired: Scenario = { ...edChestPainScenario, status: "retired" };
    const approvedNewer: Scenario = { ...edChestPainScenario, version: 2, status: "approved" };
    const pool = await poolWith([retired, approvedNewer]);
    expect(versionsOf(pool, edChestPainScenario.scenarioId)).toEqual([2]);
  });

  it("an older approved version does not come back when a newer version is retired", async () => {
    const approvedOlder: Scenario = { ...edChestPainScenario, status: "approved" };
    const retiredNewer: Scenario = { ...edChestPainScenario, version: 2, status: "retired" };
    const pool = await poolWith([approvedOlder, retiredNewer]);
    expect(versionsOf(pool, edChestPainScenario.scenarioId)).toEqual([]);
  });

  it("a stored draft at the built-in version does not retire the built-in case", async () => {
    const draft: Scenario = { ...edChestPainScenario, status: "draft" };
    const pool = await poolWith([draft]);
    expect(versionsOf(pool, edChestPainScenario.scenarioId)).toEqual([edChestPainScenario.version]);
  });

  it("a case written in the admin site is offered once, at its newest approved version", async () => {
    const written = (version: number): Scenario => ({ ...edChestPainScenario, scenarioId: "authored_case", version, status: "approved" });
    for (const stored of [[written(1), written(2)], [written(2), written(1)]]) {
      expect(versionsOf(await poolWith(stored), "authored_case")).toEqual([2]);
    }
  });
});
