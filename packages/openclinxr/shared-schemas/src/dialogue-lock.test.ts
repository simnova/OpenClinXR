import { dialogueLockProblems, type DialogueLockLine } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";

function line(overrides: Partial<DialogueLockLine> & { seedId: string }): DialogueLockLine {
  return {
    producedTags: [],
    questionKeys: [`actor:${overrides.seedId}`],
    hasVisibleFallbackFact: true,
    ...overrides,
  };
}

describe("dialogue lock rule", () => {
  it("refuses a line locked until an action no line produces", () => {
    const problems = dialogueLockProblems([
      line({ seedId: "generic", producedTags: ["ask_history"] }),
      line({ seedId: "locked_no_producer", lockedUntilTag: "never_produced", producedTags: ["ask_history"] }),
    ]);
    expect(problems.map((problem) => problem.kind)).toEqual(["tag_not_produced"]);
    expect(problems[0]?.message).toContain("locked_no_producer");
    expect(problems[0]?.message).toContain("never_produced");
  });

  it("refuses a line waiting on itself", () => {
    const problems = dialogueLockProblems([
      line({ seedId: "generic", producedTags: ["ask_history"] }),
      line({ seedId: "self_waiting", lockedUntilTag: "own_tag", producedTags: ["own_tag"] }),
    ]);
    expect(problems.map((problem) => problem.kind)).toEqual(["unopenable_cycle"]);
    expect(problems[0]?.message).toContain("self_waiting");
  });

  it("refuses two lines waiting on each other and accepts the same pair once a third unlocked line produces one tag", () => {
    const cycle = dialogueLockProblems([
      line({ seedId: "generic", producedTags: ["ask_history"] }),
      line({ seedId: "waiting_a", lockedUntilTag: "tag_b", producedTags: ["tag_a"] }),
      line({ seedId: "waiting_b", lockedUntilTag: "tag_a", producedTags: ["tag_b"] }),
    ]);
    expect(cycle.map((problem) => [problem.seedId, problem.kind])).toEqual([
      ["waiting_a", "unopenable_cycle"],
      ["waiting_b", "unopenable_cycle"],
    ]);

    const opened = dialogueLockProblems([
      line({ seedId: "generic", producedTags: ["ask_history", "tag_b"] }),
      line({ seedId: "waiting_a", lockedUntilTag: "tag_b", producedTags: ["tag_a"] }),
      line({ seedId: "waiting_b", lockedUntilTag: "tag_a", producedTags: ["tag_b"] }),
    ]);
    expect(opened).toEqual([]);
  });

  it("refuses a locked line with no same-question line and no visible fact, and accepts either fallback", () => {
    const noFallback = dialogueLockProblems([
      line({ seedId: "generic", producedTags: ["ask_history", "earn_tag"] }),
      line({
        seedId: "locked_lonely",
        lockedUntilTag: "earn_tag",
        producedTags: ["ask_history"],
        questionKeys: ["actor:parent:lonely question"],
        hasVisibleFallbackFact: false,
      }),
    ]);
    expect(noFallback.map((problem) => problem.kind)).toEqual(["no_fallback"]);

    const sameQuestion = dialogueLockProblems([
      line({ seedId: "generic", producedTags: ["ask_history", "earn_tag"], questionKeys: ["actor:parent:lonely question"] }),
      line({
        seedId: "locked_lonely",
        lockedUntilTag: "earn_tag",
        producedTags: ["ask_history"],
        questionKeys: ["actor:parent:lonely question"],
        hasVisibleFallbackFact: false,
      }),
    ]);
    expect(sameQuestion).toEqual([]);

    const visibleFact = dialogueLockProblems([
      line({ seedId: "generic", producedTags: ["ask_history", "earn_tag"] }),
      line({
        seedId: "locked_lonely",
        lockedUntilTag: "earn_tag",
        producedTags: ["ask_history"],
        questionKeys: ["actor:parent:lonely question"],
        hasVisibleFallbackFact: true,
      }),
    ]);
    expect(visibleFact).toEqual([]);
  });

  it("skips producer checks when produced tags are unknown but still refuses a missing fallback", () => {
    const problems = dialogueLockProblems([
      line({ seedId: "generic", producedTags: undefined }),
      line({
        seedId: "locked_unknown",
        lockedUntilTag: "some_tag",
        producedTags: undefined,
        questionKeys: ["actor:parent:lonely question"],
        hasVisibleFallbackFact: false,
      }),
    ]);
    expect(problems.map((problem) => problem.kind)).toEqual(["no_fallback"]);
  });
});
