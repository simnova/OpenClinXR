/**
 * PHY10: deterministic exam-request detection on the server.
 *
 * The learner's free sentence is matched against one phrase table per
 * movement id from the local motion service list
 * (`tools/openclinxr/motion-service/movements.json`). One movement per turn:
 * phrases are tried in the table order below (both-arms before one arm,
 * both-ways head turn before one-way). A sentence only counts as a request
 * when it carries a request wrapper ("can you", "could you", "please", ...)
 * or starts with the movement verb (imperative). Mentions and past-tense
 * questions ("did you raise your arm?") are not requests. A negated request
 * ("don't raise your arm", "don't move") is not a request either.
 *
 * Deliberate narrowing vs movements.json: wave's "say hello" pattern is not
 * used — asking the patient to speak is dialogue, not a movement request.
 *
 * Posture gate: a lying person is not offered lean-forward (the motion
 * service omits that posture). "The other arm" resolves against the side
 * raised last (`lastRaisedSide`); with no prior side it is ambiguous and no
 * movement is offered. There is no case field that forbids a movement
 * today (checked ActorCardSchema: no movementRestrictions or equivalent),
 * so no case-level refusal is invented here.
 */

export type ExamMovementId =
  | "raise-right-arm"
  | "raise-left-arm"
  | "raise-both-arms"
  | "wave"
  | "point-at-monitor"
  | "lean-forward"
  | "turn-head"
  | "turn-head-left"
  | "turn-head-right"
  | "shrug"
  | "deep-breath";

export type ExamRequestPosture = "seated" | "lying" | "standing";

export type ExamNoRequestReason =
  | "no_match"
  | "negated"
  | "past_tense"
  | "ambiguous_other_arm"
  | "posture_not_offered";

export type ExamRequestDetection =
  | { kind: "request"; movementId: ExamMovementId }
  | { kind: "none"; reason: ExamNoRequestReason; movementId?: ExamMovementId };

export interface ExamRequestDetectionContext {
  posture?: ExamRequestPosture | null;
  lastRaisedSide?: "left" | "right" | null;
}

const RAISE_VERB = "(?:raise|lift|hold up|put up|bring up)";
const REQUEST_WRAPPER =
  /\b(?:can you|could you|will you|would you|please|i need you to|i'?d like you to|i want you to)\b/u;
const IMPERATIVE_START =
  /^\s*(?:please\s+|now\s+|ok(?:ay)?\s+)?(raise|lift|hold|put|bring|wave|point|lean|sit|bend|turn|look|shrug|breathe|inhale|take|show)\b/u;

const NEGATED =
  /\b(?:do not|don't|dont|never|no need to|please do not)\b[^,;]{0,40}\b(?:move|raise|lift|turn|lean|wave|shrug|breathe|take|point|sit|bend)\b/u;
const STANDALONE_REFUSAL = /\b(?:do not|don't|dont)\s+move\b/u;

const PAST_AUXILIARY =
  /\b(?:did|have|has|had|were|was)\b[^,;]{0,24}\b(?:raise|raised|lift|lifted|wave|waved|turn|turned|lean|leaned|shrug|shrugged|point|pointed|breathe|take|took)\b/u;
const PAST_TIME = /\b(?:yesterday|earlier|last night|last time|last week|just now|already)\b/u;

function normalizeSentences(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’‘]/gu, "'")
    .split(/[.!?;]+/u)
    .map((part) => part.replace(/\s+/gu, " ").trim())
    .filter((part) => part.length > 0);
}

function isRequestForm(sentence: string): boolean {
  return REQUEST_WRAPPER.test(sentence) || IMPERATIVE_START.test(sentence);
}

/** Stripped imperative check used only by the direction-less turn-head phrase. */
function startsWithTurnHead(sentence: string): boolean {
  const stripped = sentence
    .replace(/^\s*(?:please\s+|now\s+|ok(?:ay)?\s+|can you\s+|could you\s+|will you\s+|would you\s+)/u, "")
    .trim();
  return /^turn\s+(?:your\s+)?head\b/u.test(stripped);
}

type RawMatch = { movementId: ExamMovementId } | { ambiguousOtherArm: true } | undefined;

function matchSentence(sentence: string, context: ExamRequestDetectionContext): RawMatch {
  const bothArms = new RegExp(
    String.raw`\b${RAISE_VERB}\s+(?:your\s+)?(?:both\s+|two\s+)?(?:arms|hands)\b`,
    "u",
  );
  // "raise your arms" (plural, no side word) is both arms; a side word is
  // handled by the one-arm patterns below because this pattern has none.
  if (bothArms.test(sentence)) return { movementId: "raise-both-arms" };

  const otherArm = new RegExp(String.raw`\b${RAISE_VERB}\b[^,;]{0,24}\bother\s+(?:arm|hand)\b`, "u");
  if (otherArm.test(sentence)) {
    if (context.lastRaisedSide === "right") return { movementId: "raise-left-arm" };
    if (context.lastRaisedSide === "left") return { movementId: "raise-right-arm" };
    return { ambiguousOtherArm: true };
  }

  if (
    /\bturn\s+(?:your\s+)?head\b[^,;]{0,32}\b(?:left\s+and\s+right|right\s+and\s+left)\b/u.test(sentence)
    || /\bturn\s+(?:your\s+)?head\b[^,;]{0,20}\bside\s+to\s+side\b/u.test(sentence)
    || /\blook\s+(?:left\s+and\s+right|right\s+and\s+left|side\s+to\s+side|from\s+side\s+to\s+side)\b/u.test(sentence)
  ) {
    return { movementId: "turn-head" };
  }
  if (startsWithTurnHead(sentence) && !/\b(?:left|right)\b/u.test(sentence)) {
    return { movementId: "turn-head" };
  }

  if (/\bpoint\s+(?:at|to)\s+(?:the\s+)?(?:monitor|chart|screen)\b/u.test(sentence)
    || /\bshow\s+me\s+(?:the\s+)?(?:monitor|chart|screen)\b/u.test(sentence)) {
    return { movementId: "point-at-monitor" };
  }

  if (/\b(?:lean|sit|bend)\s+forward\b/u.test(sentence)) {
    return { movementId: "lean-forward" };
  }

  if (/\bturn\s+(?:your\s+)?head\b[^,;]{0,24}\bleft\b/u.test(sentence)
    || /\blook\s+(?:to\s+)?(?:your\s+)?left\b/u.test(sentence)
    || /\blook\s+over\s+(?:your\s+)?left\s+shoulder\b/u.test(sentence)) {
    return { movementId: "turn-head-left" };
  }
  if (/\bturn\s+(?:your\s+)?head\b[^,;]{0,24}\bright\b/u.test(sentence)
    || /\blook\s+(?:to\s+)?(?:your\s+)?right\b/u.test(sentence)
    || /\blook\s+over\s+(?:your\s+)?right\s+shoulder\b/u.test(sentence)) {
    return { movementId: "turn-head-right" };
  }

  if (/\b(?:deep\s+breath|take\s+a\s+(?:deep\s+)?breath|breathe\s+deeply|inhale\s+deeply|breath\s+deeply)\b/u.test(sentence)) {
    return { movementId: "deep-breath" };
  }

  if (/\bshrug\b/u.test(sentence)) return { movementId: "shrug" };

  if (/\bwave\b/u.test(sentence)) return { movementId: "wave" };

  const rightArm = new RegExp(
    String.raw`\b${RAISE_VERB}\b[^,;]{0,24}\bright\s+(?:arm|hand)\b|\b${RAISE_VERB}\s+your\s+right\b|\bright\s+(?:arm|hand)\s+(?:up|please)\b`,
    "u",
  );
  if (rightArm.test(sentence)) return { movementId: "raise-right-arm" };

  const leftArm = new RegExp(
    String.raw`\b${RAISE_VERB}\b[^,;]{0,24}\bleft\s+(?:arm|hand)\b|\b${RAISE_VERB}\s+your\s+left\b|\bleft\s+(?:arm|hand)\s+(?:up|please)\b`,
    "u",
  );
  if (leftArm.test(sentence)) return { movementId: "raise-left-arm" };

  return undefined;
}

/**
 * Detect an exam movement request in one learner sentence.
 * Pure and deterministic: same text + context always gives the same answer.
 */
export function detectExamRequest(text: string, context: ExamRequestDetectionContext = {}): ExamRequestDetection {
  let deferred: Extract<ExamRequestDetection, { kind: "none" }> | undefined;
  for (const sentence of normalizeSentences(text)) {
    if (STANDALONE_REFUSAL.test(sentence)) {
      return { kind: "none", reason: "negated" };
    }
    const match = matchSentence(sentence, context);
    if (match === undefined) continue;
    if ("ambiguousOtherArm" in match) {
      deferred ??= { kind: "none", reason: "ambiguous_other_arm" };
      continue;
    }
    const { movementId } = match;
    if (NEGATED.test(sentence)) {
      return { kind: "none", reason: "negated", movementId };
    }
    const past = PAST_AUXILIARY.test(sentence) || PAST_TIME.test(sentence);
    if (past) {
      deferred ??= { kind: "none", reason: "past_tense", movementId };
      continue;
    }
    if (!isRequestForm(sentence)) continue;
    if (movementId === "lean-forward" && context.posture === "lying") {
      return { kind: "none", reason: "posture_not_offered", movementId };
    }
    return { kind: "request", movementId };
  }
  return deferred ?? { kind: "none", reason: "no_match" };
}
