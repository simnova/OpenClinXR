import { describe, expect, it } from "vitest";
import { initialDialogueTextForScenario } from "@xr-dialogue-lib/actor-turn-playback";

/**
 * U7 — the patient's own first sentence comes from the one resolved case.
 *
 * Known-good: a bank case's opening is the bank patient actor's
 * `openingUtterance`, prefixed with the patient's display name.
 * Broken link (elephant §1 "Chart and speech"): the lookup consulted
 * only the fixture bank, so an approved authored case not in the bank
 * got "[missing patient opening utterance]" — or, with a matched ED
 * bundle, the chest pain runtime line.
 */
const AUTHORED_ID = "authored_breathlessness_v1";
const RUNTIME_CHEST_LINE = "Robert Hayes: It feels heavy, like someone is sitting on my chest.";
const resolvedCase = {
  actors: [
    {
      actorId: "patient_james_okafor_v1",
      role: "patient",
      displayName: "James Okafor",
      openingUtterance: "Doctor, I have been wheezing all night",
    },
  ],
};

describe("the resolved case speaks first (U7)", () => {
  it("the opening line is the resolved patient's own first sentence, prefixed with his name", () => {
    const text = initialDialogueTextForScenario({
      scenarioId: AUTHORED_ID,
      scenario: resolvedCase,
      bundleMismatch: true,
      runtimeInitialDialogueText: RUNTIME_CHEST_LINE,
    });
    expect(text).toBe("James Okafor: Doctor, I have been wheezing all night");
    expect(text).not.toContain("Robert Hayes");
    expect(text).not.toContain("chest");
  });

  it("a resolved case without an opening says so loudly and never falls back to the runtime chest line", () => {
    const text = initialDialogueTextForScenario({
      scenarioId: AUTHORED_ID,
      scenario: {
        actors: [
          { actorId: "patient_james_okafor_v1", role: "patient", displayName: "James Okafor" },
        ],
      },
      bundleMismatch: false,
      runtimeInitialDialogueText: RUNTIME_CHEST_LINE,
    });
    expect(text).toBe("James Okafor: [missing patient opening utterance]");
    expect(text).not.toContain("Robert Hayes");
  });

  it("a resolved case with no patient actor at all still invents no speech", () => {
    const text = initialDialogueTextForScenario({
      scenarioId: AUTHORED_ID,
      scenario: { actors: [] },
      bundleMismatch: true,
      runtimeInitialDialogueText: RUNTIME_CHEST_LINE,
    });
    expect(text).toBe("Patient: [missing patient opening utterance]");
  });

  it("the built-in chest pain case is unchanged when no resolved case is passed", () => {
    const text = initialDialogueTextForScenario({
      scenarioId: "ed_chest_pain_priority_v1",
      bundleMismatch: false,
      runtimeInitialDialogueText: RUNTIME_CHEST_LINE,
    });
    expect(text).toBe(RUNTIME_CHEST_LINE);
  });

  it("U7b: with the false bundle stamp and no case yet, the production loading text is spoken — not the chest line", () => {
    const text = initialDialogueTextForScenario({
      scenarioId: AUTHORED_ID,
      bundleMismatch: false,
      runtimeInitialDialogueText: RUNTIME_CHEST_LINE,
      loadingText: "Loading this case...",
    });
    expect(text).toBe("Loading this case...");
    expect(text).not.toContain("Robert Hayes");
  });

  it("U7b: a resolved case wins over the loading text", () => {
    const text = initialDialogueTextForScenario({
      scenarioId: AUTHORED_ID,
      scenario: resolvedCase,
      bundleMismatch: false,
      runtimeInitialDialogueText: RUNTIME_CHEST_LINE,
      loadingText: "Loading this case...",
    });
    expect(text).toBe("James Okafor: Doctor, I have been wheezing all night");
  });

  it("the patient display name comes from the resolved case when one is passed", () => {
    expect(initialDialogueTextForScenario({ scenarioId: AUTHORED_ID, scenario: resolvedCase }).split(":")[0]).toBe("James Okafor");
    expect(initialDialogueTextForScenario({ scenarioId: "ed_chest_pain_priority_v1" }).split(":")[0]).toBe("Robert Hayes");
    expect(initialDialogueTextForScenario({ scenarioId: AUTHORED_ID })).toBe("Patient: [missing patient opening utterance]");
  });
});
