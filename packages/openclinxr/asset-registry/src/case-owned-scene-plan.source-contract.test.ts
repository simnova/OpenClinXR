import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("case-owned-scene-plan source contract", () => {
  it("stays browser-safe (no node: imports)", () => {
    const source = readFileSync(new URL("./case-owned-scene-plan.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/from "node:/u);
  });
});
