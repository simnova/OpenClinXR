import { describe, expect, it } from "vitest";
import {
  
  classifyEmotionEventDetailed,
} from "@conversation-policy-lib/emotion";

describe("EmotionEventClassifier default (fail-closed)", () => {
  it("defaults unknown learner input to learner_unclassified", () => {
    expect(classifyEmotionEventDetailed({ text: "qqq-not-an-allowlisted-cue" }).kind).toBe(
      "learner_unclassified",
    );
  });

  it("defaults empty and missing transcripts to learner_unclassified", () => {
    expect(classifyEmotionEventDetailed({ text: "" }).kind).toBe("learner_unclassified");
    expect(classifyEmotionEventDetailed({}).kind).toBe("learner_unclassified");
  });

  it("never defaults to learner_clinical_question", () => {
    expect(classifyEmotionEventDetailed({ text: "anything at all" }).kind).not.toBe(
      "learner_clinical_question",
    );
  });

  it("is deterministic: same input produces the same kind", () => {
    const input = { text: "when did the pain start" };
    expect(classifyEmotionEventDetailed(input).kind).toBe(classifyEmotionEventDetailed(input).kind);
  });
});

describe("EmotionEventClassifier machine flags", () => {
  it("classifies a barge-in flag as learner_interruption before any text rule", () => {
    expect(
      classifyEmotionEventDetailed({ text: "calm down", bargeIn: true }).kind,
    ).toBe("learner_interruption");
  });

  it("classifies a station silence timeout as actor_silence_timeout", () => {
    expect(
      classifyEmotionEventDetailed({ text: "", silenceTimeout: true }).kind,
    ).toBe("actor_silence_timeout");
  });
});

describe("EmotionEventClassifier allowlist rule matches", () => {
  it("matches empathetic validation phrases", () => {
    expect(classifyEmotionEventDetailed({ text: "i understand this is hard" }).kind).toBe(
      "learner_empathetic",
    );
  });

  it("does not match empathetic phrases inside a negation", () => {
    expect(classifyEmotionEventDetailed({ text: "i don't understand why you're upset" }).kind).toBe(
      "learner_unclassified",
    );
  });

  it("matches dismissive / premature-reassurance phrases", () => {
    expect(classifyEmotionEventDetailed({ text: "calm down, it's nothing" }).kind).toBe(
      "learner_dismissive",
    );
  });

  it("ranks dismissal above empathy when a sentence patronizes", () => {
    expect(
      classifyEmotionEventDetailed({ text: "i understand but you need to calm down" }).kind,
    ).toBe("learner_dismissive");
  });

  it("matches authored clinical-question phrases only", () => {
    expect(classifyEmotionEventDetailed({ text: "when did the pain start" }).kind).toBe(
      "learner_clinical_question",
    );
    expect(classifyEmotionEventDetailed({ text: "any allergies or medications" }).kind).toBe(
      "learner_clinical_question",
    );
  });

  it("matches personal identity probes", () => {
    expect(classifyEmotionEventDetailed({ text: "are you married?" }).kind).toBe(
      "learner_personal_question",
    );
  });

  it("classifies a whole-utterance backchannel as acknowledgement", () => {
    expect(classifyEmotionEventDetailed({ text: "mm-hmm" }).kind).toBe("learner_acknowledgement");
    expect(classifyEmotionEventDetailed({ text: "ok, got it" }).kind).toBe("learner_acknowledgement");
  });

  it("does not treat a question starting with ok as a backchannel", () => {
    expect(classifyEmotionEventDetailed({ text: "ok what medications do you take" }).kind).toBe(
      "learner_clinical_question",
    );
  });

  it("fires from an emotion_acknowledged trace tag with no lexical cue", () => {
    expect(
      classifyEmotionEventDetailed({ text: "mmm", traceTags: ["emotion_acknowledged"] }).kind,
    ).toBe("learner_empathetic");
  });

  it("reports the matched rule id for Q4 traces", () => {
    const verdict = classifyEmotionEventDetailed({ text: "calm down" });
    expect(verdict).toEqual({
      kind: "learner_dismissive",
      source: "rule_match",
      ruleId: "r_dismissive_v1",
      matchedPhrase: "calm down",
      matchedTraceTag: null,
    });
  });

  it("is punctuation- and apostrophe-agnostic", () => {
    expect(classifyEmotionEventDetailed({ text: "I’m sorry, that must be scary." }).kind).toBe(
      "learner_empathetic",
    );
    expect(classifyEmotionEventDetailed({ text: "I'm sorry, that must be scary." }).kind).toBe(
      "learner_empathetic",
    );
  });
});

describe("EmotionEventClassifier authored rules", () => {
  it("respects actorRole gating when rules carry one", () => {
    const gated = [
      { id: "r_dismissive_v1", kind: "learner_dismissive" as const, anyToken: ["calm down"], actorRole: ["family"] },
    ];
    expect(classifyEmotionEventDetailed({ text: "calm down" }, gated).kind).toBe("learner_unclassified");
    expect(classifyEmotionEventDetailed({ text: "calm down", actorRole: "family" }, gated).kind).toBe(
      "learner_dismissive",
    );
  });
});
