import { describe, expect, it } from "vitest";
import { type LashGitHistory, validateLashAncestorChain } from "./shipped-lash-ancestor.js";

// Item 18z94 stacked a second byteLineage level on the partner: the emitted lash input is the OLDER level's
// pre-image and no commit records the newest pre-image, so the walk must take the level step, not a git bridge.
const [live, a, b, emitted] = ["1", "a", "b", "e"].map((c) => c.repeat(64)) as [string, string, string, string];
const noHistory: LashGitHistory = { isShallow: () => false, glbStates: () => [] };

describe("the lash-ancestor walk steps through older byteLineage levels", () => {
  it("reaches the emitted input through an older level when no commit records the newest pre-image", () => {
    const stacked = {
      outputSha256: live,
      byteLineage: { preImageSha256: a, recordedBefore: { outputSha256: a, byteLineage: { preImageSha256: emitted, recordedBefore: { outputSha256: emitted } } } },
    };
    expect(validateLashAncestorChain("fixture.glb", live, stacked, emitted, noHistory)).toEqual([live, a, emitted]);
    expect(() => validateLashAncestorChain("fixture.glb", live, stacked, "f".repeat(64), noHistory)).toThrow(/fetch-depth/);
  });

  it("does not take a level step after a sidecar block step", () => {
    // teethSwapB1 steps a -> b; an older level would reach the emitted input from b, but the walk must fall to
    // the git bridge and fail closed on the empty history.
    const afterBlock = {
      outputSha256: live,
      teethSwapB1: { input: { sha256: b }, output: { sha256: a } },
      byteLineage: {
        preImageSha256: a,
        recordedBefore: { outputSha256: a, byteLineage: { preImageSha256: b, recordedBefore: { outputSha256: b, byteLineage: { preImageSha256: emitted, recordedBefore: { outputSha256: emitted } } } } },
      },
    };
    expect(() => validateLashAncestorChain("fixture.glb", live, afterBlock, emitted, noHistory)).toThrow(/fetch-depth/);
  });
});
