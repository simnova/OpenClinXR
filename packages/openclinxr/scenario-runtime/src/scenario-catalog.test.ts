import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import type { Scenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import { resolveScenarioById } from "./scenario-catalog.js";

const fixtureBackedRequestedId = edChestPainScenario.scenarioId;

function syntheticAuthoredScenario(scenarioId: string): Scenario {
  return {
    ...edChestPainScenario,
    scenarioId,
  };
}

describe("resolveScenarioById", () => {
  it("rejects when the port returns a scenario whose scenarioId differs from the requested ID", async () => {
    const mismatched: Scenario = syntheticAuthoredScenario("synthetic-authored-different-id");
    const port = {
      getAuthoredScenario: async (requestedId: string): Promise<Scenario | undefined> => {
        expect(requestedId).toBe(fixtureBackedRequestedId);
        return mismatched;
      },
    };

    await expect(resolveScenarioById(fixtureBackedRequestedId, port)).rejects.toThrow(
      `ScenarioCatalogPort returned scenario 'synthetic-authored-different-id' for requested id '${fixtureBackedRequestedId}'`,
    );
  });

  it("returns the authored scenario when the port result matches the requested ID", async () => {
    const matchingOverride = syntheticAuthoredScenario(fixtureBackedRequestedId);
    const port = {
      getAuthoredScenario: async () => matchingOverride,
    };

    const resolved = await resolveScenarioById(fixtureBackedRequestedId, port);

    expect(resolved).toEqual({
      scenario: matchingOverride,
      catalogSource: "authored",
    });
  });

  it("falls back to the fixture when the port returns undefined", async () => {
    const port = {
      getAuthoredScenario: async () => undefined,
    };

    const resolved = await resolveScenarioById(fixtureBackedRequestedId, port);

    expect(resolved).toEqual({
      scenario: edChestPainScenario,
      catalogSource: "fixture",
    });
  });

  it("propagates port rejection", async () => {
    const portError = new Error("persistence unavailable");
    const port = {
      getAuthoredScenario: async () => {
        throw portError;
      },
    };

    await expect(resolveScenarioById(fixtureBackedRequestedId, port)).rejects.toBe(portError);
  });
});
