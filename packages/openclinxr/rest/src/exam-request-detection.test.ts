import { describe, expect, it } from "vitest";
import {
  type ExamMovementId,
  type ExamRequestDetectionContext,
  detectExamRequest,
} from "./exam-request-detection.js";

type Case = {
  text: string;
  expected: ExamMovementId | null;
  context?: ExamRequestDetectionContext;
};

const REQUESTS: Case[] = [
  { text: "can you raise your right arm?", expected: "raise-right-arm" },
  { text: "please raise your left arm", expected: "raise-left-arm" },
  { text: "could you lift your right hand?", expected: "raise-right-arm" },
  { text: "raise both arms please", expected: "raise-both-arms" },
  { text: "can you raise both arms?", expected: "raise-both-arms" },
  { text: "lift both hands", expected: "raise-both-arms" },
  { text: "raise your arms please", expected: "raise-both-arms" },
  { text: "wave at me please", expected: "wave" },
  { text: "can you wave?", expected: "wave" },
  { text: "could you wave goodbye?", expected: "wave" },
  { text: "please point at the monitor", expected: "point-at-monitor" },
  { text: "point to the screen please", expected: "point-at-monitor" },
  { text: "show me the monitor please", expected: "point-at-monitor" },
  { text: "lean forward please", expected: "lean-forward" },
  { text: "can you sit forward?", expected: "lean-forward" },
  { text: "bend forward a little", expected: "lean-forward" },
  { text: "turn your head left", expected: "turn-head-left" },
  { text: "could you turn your head to the right?", expected: "turn-head-right" },
  { text: "look left please", expected: "turn-head-left" },
  { text: "look to your right", expected: "turn-head-right" },
  { text: "look over your left shoulder", expected: "turn-head-left" },
  { text: "look over your right shoulder", expected: "turn-head-right" },
  { text: "turn your head left and right", expected: "turn-head" },
  { text: "look side to side", expected: "turn-head" },
  { text: "turn your head from side to side", expected: "turn-head" },
  { text: "turn your head please", expected: "turn-head" },
  { text: "shrug your shoulders", expected: "shrug" },
  { text: "can you shrug?", expected: "shrug" },
  { text: "take a deep breath", expected: "deep-breath" },
  { text: "breathe deeply please", expected: "deep-breath" },
  { text: "inhale deeply", expected: "deep-breath" },
  { text: "please take a deep breath", expected: "deep-breath" },
  {
    text: "can you raise the other arm?",
    expected: "raise-left-arm",
    context: { lastRaisedSide: "right" },
  },
  {
    text: "now lift the other hand",
    expected: "raise-right-arm",
    context: { lastRaisedSide: "left" },
  },
  { text: "can you raise your right?", expected: "raise-right-arm" },
  { text: "hold up your left arm", expected: "raise-left-arm" },
  { text: "put up your right arm please", expected: "raise-right-arm" },
];

const NON_REQUESTS: Case[] = [
  { text: "did you raise your arm?", expected: null },
  { text: "did you raise your right arm?", expected: null },
  { text: "have you raised your right arm before?", expected: null },
  { text: "were you able to lift your left arm yesterday?", expected: null },
  { text: "don't move", expected: null },
  { text: "please don't raise your right arm", expected: null },
  { text: "do not turn your head left", expected: null },
  { text: "never wave at me", expected: null },
  { text: "don't take a deep breath yet", expected: null },
  { text: "your right arm hurts when you move it", expected: null },
  { text: "the monitor shows your heart rate", expected: null },
  { text: "I saw you raise your right arm yesterday", expected: null },
  { text: "can you describe your pain?", expected: null },
  { text: "how long have you had this pain?", expected: null },
  { text: "did you take a deep breath earlier?", expected: null },
  { text: "turn left at the corridor", expected: null },
  { text: "the wave of pain comes and goes", expected: null },
  { text: "I need to point out your results are ready", expected: null },
  { text: "leaning forward, he described the pain", expected: null },
  { text: "he shrugged his shoulders", expected: null },
  { text: "breathe normally and tell me what happened", expected: null },
  { text: "can you raise the other arm?", expected: null },
  { text: "raise the other arm", expected: null },
  { text: "what does a deep breath feel like?", expected: null },
  { text: "please describe how you usually turn your head", expected: null },
  { text: "your left arm is weaker than your right arm", expected: null },
  { text: "point at the monitor was the instruction yesterday", expected: null },
  { text: "lean forward please", expected: null, context: { posture: "lying" } },
  { text: "can you lean forward?", expected: null, context: { posture: "lying" } },
  { text: "how is your breathing today?", expected: null },
  { text: "can you move your finger?", expected: null },
  { text: "raise your voice please", expected: null },
  { text: "the other arm hurts too", expected: null },
  { text: "when did the pain start?", expected: null },
  { text: "she raised her left arm during the examination", expected: null },
  { text: "can you tell me about the monitor alarm?", expected: null },
  { text: "please sit down and rest", expected: null },
];

describe("exam request detection (PHY10 table)", () => {
  it("the table has at least 60 sentences and at least half are non-requests", () => {
    expect(REQUESTS.length + NON_REQUESTS.length).toBeGreaterThanOrEqual(60);
    expect(NON_REQUESTS.length * 2).toBeGreaterThanOrEqual(REQUESTS.length + NON_REQUESTS.length);
    expect(REQUESTS.length).toBeGreaterThanOrEqual(30);
    expect(NON_REQUESTS.length).toBeGreaterThanOrEqual(30);
  });

  for (const testCase of [...REQUESTS, ...NON_REQUESTS]) {
    it(`${JSON.stringify(testCase.text)} -> ${testCase.expected}`, () => {
      const detection = detectExamRequest(testCase.text, testCase.context ?? {});
      if (testCase.expected === null) {
        expect(detection.kind, testCase.text).toBe("none");
      } else {
        expect(detection, testCase.text).toEqual({ kind: "request", movementId: testCase.expected });
      }
    });
  }

  it("names the reason for the brief's guard cases", () => {
    expect(detectExamRequest("did you raise your right arm?")).toMatchObject({ reason: "past_tense" });
    expect(detectExamRequest("don't move")).toMatchObject({ reason: "negated" });
    expect(detectExamRequest("don't raise your right arm")).toMatchObject({ reason: "negated" });
    expect(detectExamRequest("raise the other arm")).toMatchObject({ reason: "ambiguous_other_arm" });
    expect(detectExamRequest("lean forward please", { posture: "lying" })).toMatchObject({
      reason: "posture_not_offered",
      movementId: "lean-forward",
    });
    expect(detectExamRequest("what is your name?")).toMatchObject({ reason: "no_match" });
  });

  it("still offers lean-forward seated and standing", () => {
    expect(detectExamRequest("lean forward please", { posture: "seated" }).kind).toBe("request");
    expect(detectExamRequest("lean forward please", { posture: "standing" }).kind).toBe("request");
  });
});
