import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("accepted-scene-plan source contract", () => {
  it("stays browser-safe (no node: imports)", () => {
    const source = readFileSync(new URL("./accepted-scene-plan.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/from "node:/u);
  });
});
