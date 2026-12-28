import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));

describe("the admin shell shows the factory run record (source wiring)", () => {
  it("(5) the seed blueprint workbench mounts FactoryRunProgressPanel with fetched cases", () => {
    const seedBlueprint = readFileSync(join(SRC, "seed-blueprint-workbench.tsx"), "utf8");
    expect(seedBlueprint).toContain("FactoryRunProgressPanel");
    expect(seedBlueprint).toContain("fetchFactoryRunTable");
    // the panel's cases come from state fed by the fetch, never a literal
    expect(seedBlueprint).not.toMatch(/<FactoryRunProgressPanel\s+cases=\{\[/);
  });
});
