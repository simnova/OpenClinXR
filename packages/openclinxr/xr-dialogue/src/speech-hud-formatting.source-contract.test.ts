import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("speech-hud-formatting source contract", () => {
  it("keeps required runtime speech/realism strings", () => {
    const source = readFileSync(new URL("./speech-hud-formatting.ts", import.meta.url), "utf8");
    expect(source).toContain("until actor-specific humanoid gate evidence attaches");
    expect(source).toContain("emotion transition cue present");
    expect(source).toContain("actor realism requirement pending");
    expect(source).toContain("actorRequirement.requiredCueIds.length");
  });
});
