import { describe, expect, it } from "vitest";
import { emotionalStateForPersistedActorTurn } from "@data-mongodb-lib/actor-turn-emotion";

describe("emotionalStateForPersistedActorTurn", () => {
  it("prefers affect over currentEmotion", () => {
    expect(
      emotionalStateForPersistedActorTurn({
        affect: "reassured",
        currentEmotion: "anxious",
      }),
    ).toBe("reassured");
  });

  it("uses currentEmotion when affect is absent", () => {
    expect(emotionalStateForPersistedActorTurn({ currentEmotion: "anxious" })).toBe("anxious");
  });

  it("uses neutral when both emotions are absent", () => {
    expect(emotionalStateForPersistedActorTurn({})).toBe("neutral");
  });

  it("passes a dialogue emotion through unchanged", () => {
    expect(emotionalStateForPersistedActorTurn({ affect: "concerned" })).toBe("concerned");
  });
});
