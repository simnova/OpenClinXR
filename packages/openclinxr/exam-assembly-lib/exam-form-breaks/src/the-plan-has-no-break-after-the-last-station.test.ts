import { readFileSync } from "node:fs";
import * as sharedSchemas from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";

// C56 CW1 (moved with exam-form-breaks.ts in RI16; the behaviour cases stay
// in the owner test): the plan calls the shared function and keeps no
// length - 1 rule of its own.
describe("the plan has no break after the last station", () => {
  it("CW1: the plan calls the shared function and keeps no length - 1 rule of its own", () => {
    expect(typeof (sharedSchemas as Record<string, unknown>)["effectiveBreakAfterStationOrders"]).toBe("function");
    const source = readFileSync(new URL("./exam-form-breaks.ts", import.meta.url), "utf8");
    expect(source).toMatch(/import\s*\{[^}]*\beffectiveBreakAfterStationOrders\b[^}]*\}\s*from\s*"@openclinxr\/shared-schemas"/);
    expect(source).not.toMatch(/length\s*-\s*1/);
  });
});
