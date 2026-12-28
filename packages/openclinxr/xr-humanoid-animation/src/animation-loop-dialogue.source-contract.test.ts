import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * IS-91 Clause D: source-contract assertions for xr-humanoid-animation dialogue bind,
 * moved out of apps/ui-xr/src/static-assets.test.ts (cross-package read).
 */
const animationLoop = readFileSync(new URL("./animation-loop.ts", import.meta.url), "utf8");

describe("xr-humanoid-animation dialogue source contract", () => {
  it("keeps live blueprint dialogue+emotion lipsync bind markers", () => {
    expect(animationLoop).toContain("live_blueprint_dialogue_emotion_source");
  });
});
