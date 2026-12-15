import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  factoryCaseHelpText,
  factoryCaseInvocableScenarioIds,
} from "./factory-case-cli.js";

describe("factory-case CLI discovery", () => {
  it("derives help scenarios from the accepted scenario source", () => {
    const invocable = factoryCaseInvocableScenarioIds();
    const help = factoryCaseHelpText();
    expect(invocable).toContain("peds_fever_v1");
    expect(invocable).toContain("ed_chest_pain_priority_v2");
    for (const scenarioId of invocable) expect(help).toContain(`  ${scenarioId}`);
  });

  it("documents the environment override and default report root without adding a flag", () => {
    const help = factoryCaseHelpText();
    expect(help).toContain("OPENCLINXR_FACTORY_CASE");
    expect(help).toContain(path.join(".openclinxr", "evidence", "factory-case"));
    expect(help).toContain("<output-root>/<scenario-id>/case-report.json");
    expect(help).not.toContain("--output-root");
  });
});
