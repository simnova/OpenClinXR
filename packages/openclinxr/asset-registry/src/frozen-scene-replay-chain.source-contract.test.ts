import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("frozen scene replay chain source contract", () => {
  it("keeps admission -> reopen -> case-owned solver -> seeded solver call chain wired", () => {
    const chain = [
      [
        "the admission calls the reopen",
        "./encounter-bundle-admission-mod.ts",
        /reopenFrozenScene\(input\.record,/u,
      ],
      [
        "the reopen calls the case-owned solver consumer",
        "./frozen-scene-replay-mod.ts",
        /resolveCaseOwnedScenePlan\(\{/u,
      ],
      [
        "the case-owned consumer calls the seeded solver",
        "./case-owned-scene-plan-mod.ts",
        /resolveBedsideLayoutFromSeed\(\{/u,
      ],
    ] as const;
    for (const [label, file, pattern] of chain) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8")
        .replace(/\/\*[\s\S]*?\*\//gu, "")
        .replace(/^\s*\/\/.*$/gmu, "");
      expect(pattern.test(source), `${label} (${file})`).toBe(true);
    }
  });
});
