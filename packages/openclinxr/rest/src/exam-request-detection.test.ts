import { describe, expect, it } from "vitest";
import {
  detectExamRequest,
  type ExamMovementId,
  type ExamRequestDetectionContext,
} from "./exam-request-detection.js";

type Case = {
  text: string;
  expected: ExamMovementId | null;
  context?: ExamRequestDetectionContext;
};

const REQUESTS: Case[] = [
  { text: "put your right arm up for me", expected: "raise-right-arm" },
  { text: "left arm up and hold it there", expected: "raise-left-arm" },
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
  // PHY12: wrappers and gerunds the PHY10 table missed.
  { text: "Would you mind raising your right arm?", expected: "raise-right-arm" },
  { text: "Would you mind waving at me?", expected: "wave" },
  { text: "Try lifting your left arm", expected: "raise-left-arm" },
  { text: "Try raising both arms", expected: "raise-both-arms" },
  { text: "I'd like to see you raise both arms", expected: "raise-both-arms" },
  { text: "I'd like to see you raise your right arm", expected: "raise-right-arm" },
  { text: "Let's have you take a deep breath", expected: "deep-breath" },
  { text: "Let's have you raise your left arm", expected: "raise-left-arm" },
  { text: "Go ahead and shrug", expected: "shrug" },
  { text: "Go ahead and wave at me", expected: "wave" },
  { text: "Right arm up, please", expected: "raise-right-arm" },
  { text: "Left hand up, please", expected: "raise-left-arm" },
  { text: "please take a breath", expected: "deep-breath" },
  { text: "Would you mind taking a deep breath?", expected: "deep-breath" },
  { text: "Would you mind turning your head left?", expected: "turn-head-left" },
  { text: "raise your right arm and then wave", expected: "raise-right-arm" },
  { text: "wave and then raise your right arm", expected: "wave" },
  { text: "don't raise your left arm, raise your right arm", expected: "raise-right-arm" },
  { text: "please don't wave, raise your left arm", expected: "raise-left-arm" },
  { text: "can you point at the monitor and then wave?", expected: "point-at-monitor" },
  { text: "hold up your right hand please", expected: "raise-right-arm" },
  { text: "let me see you raise your left arm", expected: "raise-left-arm" },
  { text: "could you turn your head side to side?", expected: "turn-head" },
  { text: "take a breath please", expected: "deep-breath" },
  { text: "would you mind leaning forward please", expected: "lean-forward" },
];

const NON_REQUESTS: Case[] = [
  { text: "right arm up is hard", expected: null },
  { text: "left arm up makes the pain worse", expected: null },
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
  // PHY12: the movement verb is mentioned or embedded, not asked for.
  { text: "Could you tell me if it hurts when you raise your right arm?", expected: null },
  { text: "Can you describe the wave of pain?", expected: null },
  { text: "Can you say what happens when you turn your head left?", expected: null },
  { text: "Please tell the nurse to raise her right arm", expected: null },
  { text: "Could you point to where it hurts?", expected: null },
  { text: "Can you describe what happens when you lift your left arm?", expected: null },
  { text: "Tell me whether you can raise your right arm", expected: null },
  { text: "What happens when you wave?", expected: null },
  { text: "Does it hurt when you turn your head to the right?", expected: null },
  { text: "Can you tell me how far you can raise your left arm?", expected: null },
  { text: "Please ask her to shrug", expected: null },
  { text: "Tell the doctor to turn his head left", expected: null },
  { text: "can you describe how it feels to raise your left arm?", expected: null },
  { text: "would you mind telling me when you raise your right arm?", expected: null },
  { text: "if you raise your right arm, does it hurt?", expected: null },
  { text: "when you turn your head left, tell me if it hurts", expected: null },
  { text: "he told me to raise my right arm", expected: null },
  { text: "she can wave her hand at me", expected: null },
  { text: "a wave of nausea came over her", expected: null },
  { text: "please describe the wave of pain", expected: null },
  { text: "can you point out where it hurts?", expected: null },
  { text: "what happens when you shrug?", expected: null },
  { text: "did you wave your hand to say hello earlier?", expected: null },
  { text: "the nurse raised her right arm during the examination", expected: null },
  { text: "can you point to where the pain is?", expected: null },
  { text: "please tell me if you can turn your head left", expected: null },
  { text: "how does it feel when you take a deep breath?", expected: null },
  { text: "can you say whether it hurts to raise your right arm?", expected: null },
];

describe("exam request detection (PHY10 table)", () => {
  it("the table has at least 120 sentences and at least half are non-requests", () => {
    expect(REQUESTS.length + NON_REQUESTS.length).toBeGreaterThanOrEqual(120);
    expect(NON_REQUESTS.length * 2).toBeGreaterThanOrEqual(REQUESTS.length + NON_REQUESTS.length);
    expect(REQUESTS.length).toBeGreaterThanOrEqual(60);
    expect(NON_REQUESTS.length).toBeGreaterThanOrEqual(60);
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

describe("CH1 child gate in exam request detection", () => {
  it("allows the child's movements: raise arms, wave, turn head, point, deep breath", () => {
    for (const [text, movementId] of [
      ["raise your right arm please", "raise-right-arm"],
      ["raise both arms please", "raise-both-arms"],
      ["wave at me please", "wave"],
      ["turn your head left please", "turn-head-left"],
      ["look to your right please", "turn-head-right"],
      ["point at the monitor please", "point-at-monitor"],
      ["take a deep breath please", "deep-breath"],
    ] as const) {
      expect(detectExamRequest(text, { isChild: true }), text).toEqual({ kind: "request", movementId });
    }
  });

  it("refuses lean-forward and shrug for a child, with the movement named", () => {
    expect(detectExamRequest("lean forward please", { isChild: true })).toEqual({
      kind: "none",
      reason: "child_movement_not_allowed",
      movementId: "lean-forward",
    });
    expect(detectExamRequest("can you shrug?", { isChild: true })).toEqual({
      kind: "none",
      reason: "child_movement_not_allowed",
      movementId: "shrug",
    });
    // The same sentences for an adult are unchanged.
    expect(detectExamRequest("lean forward please", { posture: "seated" }).kind).toBe("request");
    expect(detectExamRequest("can you shrug?", {}).kind).toBe("request");
  });

  it("refuses sensitive-exam requests for a child before any movement matching", () => {
    for (const text of [
      "can I examine your breasts?",
      "please perform a genital exam",
      "can you do a rectal examination?",
      "please undress for the examination",
    ]) {
      expect(detectExamRequest(text, { isChild: true }), text).toMatchObject({
        kind: "none",
        reason: "sensitive_exam_not_simulated",
      });
      // An adult request in the same room is unaffected by the gate.
      expect(detectExamRequest(text, {}).kind, text).toBe("none");
      expect(detectExamRequest(text, {}), text).not.toMatchObject({ reason: "sensitive_exam_not_simulated" });
    }
  });

  it("ordinary exams are NOT refused for a child", () => {
    for (const text of ["listen to the child's chest", "look in the ears", "press on the belly"]) {
      const detection = detectExamRequest(text, { isChild: true });
      expect(detection, text).toMatchObject({ kind: "none", reason: "no_match" });
    }
    expect(detectExamRequest("can you raise your right arm and listen to your chest?", { isChild: true })).toEqual({
      kind: "request",
      movementId: "raise-right-arm",
    });
  });
});
