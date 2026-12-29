/**
 * OBSERVABLE: learner events are not owned by a classifier that defaults unknown
 * input to learner_unclassified. emotion-engine.ts already holds when no rule
 * matches; nothing names that hold as learner_unclassified in a trace.
 *
 * DVA-5 (tsk_41e1ed13f0e69405). Direction:
 * docs/openclinxr/runtime-dialogue-voice-affect-direction-2026-09-02.md:255-257
 * — unknown → learner_unclassified → hold current dialogue state.
 * learner_clinical_question is authored-rule match only, never the unknown default.
 *
 * Diagnosis header IMMUTABLE. Flip it.fails → it and append ## FIXED below.
 *
 * claimScope: deterministic classifier default + mapper returns one plan.
 * notEvidenceFor: clinical validity, empathy scoring, Quest, live STT.
 */

/**
 * ## FIXED (DVA-5)
 *
 * - `classifyEmotionEvent` now defaults unknown learner input to
 *   `learner_unclassified` (emotion-event-classifier.ts); `learner_clinical_question`
 *   fires only from an authored allowlist rule match, never as the default.
 * - `mapEmotionPerformance` now returns one deterministic performance plan keyed
 *   on dialogue + somatic + style + ageBand (emotion-performance-mapper.ts),
 *   echoing the dialogue key and emitting allowlist-clean prosody.
 * - Both flips below are the planted assertions; the diagnosis header above is
 *   unchanged.
 */
import { describe, expect, it } from "vitest";
import { classifyEmotionEventDetailed } from "@conversation-policy-lib/emotion";
import { mapEmotionPerformance } from "@conversation-policy-lib/emotion";

describe("emotion event classifier holds on unknown", () => {
  it("(1) RED: unknown learner input classifies as learner_unclassified", () => {
    expect(classifyEmotionEventDetailed({ text: "qqq-not-an-allowlisted-cue" }).kind).toBe("learner_unclassified");
  });

  it("(2) RED: mapper emits one performance plan from dialogue+somatic+style+ageBand", () => {
    const plan = mapEmotionPerformance({
      dialogueEmotion: "calm",
      somaticEmotion: "neutral",
      styleFamily: "neutral",
      style: "neutral",
      intensityBucket: "low",
      ageBand: "school_age",
    });
    expect(plan).toEqual(expect.objectContaining({ dialogueEmotion: "calm" }));
    expect(Object.keys(plan).length).toBeGreaterThan(0);
  });
});
