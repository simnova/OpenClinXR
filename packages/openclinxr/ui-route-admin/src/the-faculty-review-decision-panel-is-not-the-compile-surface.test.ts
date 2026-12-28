import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));

describe("FacultyReviewDecisionPanel compile boundary", () => {
  it("(3) COUNTERWEIGHT: FacultyReviewDecisionPanel is not the compile surface", () => {
    const src = readFileSync(join(SRC, "faculty-review-decision-panel.tsx"), "utf8");
    expect(src).not.toMatch(/compileEncounterMaterialization|Compile this encounter/i);
  });
});
