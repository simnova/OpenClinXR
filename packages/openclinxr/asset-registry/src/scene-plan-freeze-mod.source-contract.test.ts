import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("scene-plan-freeze-mod source contract", () => {
  it("remains server-only (uses node:crypto)", () => {
    const source = readFileSync(new URL("./scene-plan-freeze-mod.ts", import.meta.url), "utf8");
    expect(source).toMatch(/from "node:crypto"/u);
  });
});
