import { describe, expect, it } from "vitest";
import {
  checkTsconfigConventions,
  describeTsconfigConventionTests,
} from "@architecture-rules-lib/checks";

describeTsconfigConventionTests();

// RI11: the published check is also used directly here so the rule test
// itself is a consumer of `checkTsconfigConventions` (the checks part's
// moved unit test imports it by package name).
describe("tsconfig conventions (published check used directly)", () => {
  it("checks the workspace tsconfigs through the published function", () => {
    const violations = checkTsconfigConventions();
    expect(violations, `TsConfig convention violations:\n${violations.join("\n")}`).toEqual([]);
  });
});
