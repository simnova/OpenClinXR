import { describe, expect, it } from "vitest";
import { knipFindings, knipIssues } from "./hygiene.js";

const ADDED_LINE = 9;
const REPORT = { issues: [{ file: "tools/a.ts", files: [], exports: [{ name: "oldOne", line: 3 }, { name: "newOne", line: ADDED_LINE }], types: [] }, { file: "tools/dead.ts", files: [{ name: "tools/dead.ts" }] }, { file: "package.json", dependencies: [{ name: "left-pad", line: 12 }] }] };

describe("hygiene", () => {
  it("refuses an unused export on an added line and only counts an older one", () => {
    const { refused, older } = knipFindings(knipIssues(JSON.stringify(REPORT)), new Map([["tools/a.ts", new Set([ADDED_LINE])]]));
    expect(older).toBe(1);
    expect(refused).toEqual([
      `tools/a.ts:${ADDED_LINE} unused or unresolved (exports): newOne`,
      "tools/dead.ts unused or unresolved (files): tools/dead.ts",
      "package.json:12 unused or unresolved (dependencies): left-pad",
    ]);
  });

  it("refuses unused files and dependencies with no base to compare with", () => {
    expect(knipFindings(REPORT.issues, new Map())).toMatchObject({ older: 2, refused: [expect.stringContaining("dead.ts"), expect.stringContaining("left-pad")] });
  });

  it("finds the report between other lines, and fails when knip printed none", () => {
    expect(knipIssues(`$ knip\n${JSON.stringify(REPORT)}\nhint`)).toHaveLength(3);
    expect(() => knipIssues("knip crashed")).toThrow(/no report/u);
  });
});
