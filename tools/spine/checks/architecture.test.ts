import { describe, expect, it } from "vitest";
import { includedTestFiles } from "./unit.js";
import { rulesLeftOutOfUnit } from "./architecture.js";

const RULES = "packages/openclinxr-verification/architecture-rules";

describe("the structure rules the unit check leaves out", () => {
  it("are read from the exclusion list, without its comments and other packages", () => {
    expect(rulesLeftOutOfUnit(`# note\n${RULES}/src/a.test.ts python\npackages/x/src/b.test.ts blender\n`)).toEqual(["src/a.test.ts"]);
  });

  it("are not run by the unit check as well", () => {
    const inUnit = includedTestFiles().filter((file) => file.startsWith(`${RULES}/`));
    expect(inUnit.length).toBeGreaterThan(0);
    expect(inUnit).not.toContain(`${RULES}/src/archunit-tests/workspace-architecture.test.ts`);
  });
});
