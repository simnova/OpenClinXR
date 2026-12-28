import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("supported-actor-placement source contract", () => {
  it("composes through composeSupportedActorWorldPosition", () => {
    const source = readFileSync(new URL("./supported-actor-placement.ts", import.meta.url), "utf8");
    expect(source).toContain("composeSupportedActorWorldPosition({");
  });
});
