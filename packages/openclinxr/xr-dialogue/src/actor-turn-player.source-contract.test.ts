import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("actor-turn-player source contract", () => {
  it("never imports dialogue-visemes / actor-turn-playback and keeps Rhubarb baker", () => {
    const source = readFileSync(new URL("./actor-turn-player.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/from ["'].*dialogue-visemes/);
    expect(source).not.toMatch(/from ["'].*actor-turn-playback/);
    expect(source).toMatch(/baker: "rhubarb"/);
  });
});
