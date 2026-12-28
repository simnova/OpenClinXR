import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("frozen-scene-replay source contract", () => {
  it("stays browser-safe (no node: imports, no layout-variation server module)", () => {
    const source = readFileSync(new URL("./frozen-scene-replay.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/from "node:/u);
    expect(source).not.toMatch(/asset-registry\/layout-variation/u);
  });
});
