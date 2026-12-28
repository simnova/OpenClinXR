import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * IS-91 Clause D: source-contract assertions for xr-actor-dialogue dialogue context,
 * moved out of apps/ui-xr/src/static-assets.test.ts (cross-package read).
 */
const dialogueContext = readFileSync(new URL("./dialogue-context.ts", import.meta.url), "utf8");

describe("xr-actor-dialogue dialogue-context source contract", () => {
  it("keeps role routing for trace-tag dialogue", () => {
    expect(dialogueContext).toContain("urgent_escalation: deps.runtimeFamilyActorId()");
    expect(dialogueContext).toContain("vitals_review: deps.runtimeClinicalTeamActorId()");
    expect(dialogueContext).toContain("history_opqrst: deps.runtimePatientActorId()");
  });
});
