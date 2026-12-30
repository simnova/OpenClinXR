import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { describe, expect, it } from "vitest";
import { resolveScenarioById, type ScenarioCatalogPort } from "@openclinxr/scenario-runtime";

describe("scenario catalog", () => {
  it("rejects mismatched authored scenario for a known fixture key", async () => {
    const knownFixtureId = "peds_asthma_parent_anxiety_v1";
    const port: ScenarioCatalogPort = {
      getAuthoredScenario: (scenarioId) => {
        if (scenarioId === knownFixtureId) {
          return {
            ...edChestPainScenario,
            scenarioId: "different_scenario_id",
          };
        }
        return undefined;
      },
    };

    const entry = await resolveScenarioById(knownFixtureId, port);

    expect(entry).toBeUndefined();
  });

  it("prefers matching authored scenario over fixture", async () => {
    const scenarioId = "peds_asthma_parent_anxiety_v1";
    const port: ScenarioCatalogPort = {
      getAuthoredScenario: (requestedId) => {
        if (requestedId === scenarioId) {
          return {
            ...edChestPainScenario,
            scenarioId,
            title: "Authored Override",
          };
        }
        return undefined;
      },
    };

    const entry = await resolveScenarioById(scenarioId, port);

    expect(entry).toBeDefined();
    expect(entry?.catalogSource).toBe("authored");
    expect(entry?.scenario.scenarioId).toBe(scenarioId);
    expect(entry?.scenario.title).toBe("Authored Override");
  });

  it("falls back to fixture when authored lookup returns undefined", async () => {
    const scenarioId = "peds_asthma_parent_anxiety_v1";
    const port: ScenarioCatalogPort = {
      getAuthoredScenario: () => undefined,
    };

    const entry = await resolveScenarioById(scenarioId, port);

    expect(entry).toBeDefined();
    expect(entry?.catalogSource).toBe("fixture");
    expect(entry?.scenario.scenarioId).toBe(scenarioId);
  });

  it("returns undefined for an unknown key", async () => {
    const port: ScenarioCatalogPort = {
      getAuthoredScenario: () => undefined,
    };

    const entry = await resolveScenarioById("nonexistent_scenario_id", port);

    expect(entry).toBeUndefined();
  });
});
