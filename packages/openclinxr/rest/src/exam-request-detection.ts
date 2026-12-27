/**
 * PHY10/PHY12: deterministic exam-request detection on the server.
 *
 * The learner's free sentence is matched against one phrase table per
 * movement id from the local motion service list
 * (`tools/openclinxr/motion-service/movements.json`). Every pattern yields a
 * candidate with the index of its verb in the sentence; candidates are tried
 * in sentence order, so in "raise your right arm and then wave" the first
 * movement asked for wins (PHY12), not a fixed movement priority.
 *
 * A candidate counts only when the movement verb is what is asked for:
 * - a request wrapper ("can you", "would you mind", "please", ...) or an
 *   imperative clause start ("raise ...", "try lifting ...", "go ahead and
 *   shrug", "right arm up, please");
 * - not embedded under a reporting verb or a subordinate clause ("can you
 *   describe the wave of pain?", "tell me if it hurts when you raise your
 *   right arm?", "please tell the nurse to raise her right arm");
 * - not a noun mention ("the wave of pain" is not the verb "wave");
 * - not negated or past tense in its own clause ("don't raise your left
 *   arm, raise your right" asks for the right arm: clauses are comma /
 *   "but" / "then" spans, so only the negated clause is refused);
 * - not about a third person ("raise her right arm").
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
 *
 * CH1 child gate: when the context says the addressed actor is a child
 * (`isChild`, from `@openclinxr/shared-schemas` child-safety), a sensitive
 * exam request (breast/genital/rectal, undressing) is refused before any
 * movement matching, and a movement outside the child's allowed list
 * (raise arms, wave, turn head, look left/right, point, deep breath) is
 * refused with its id named. Ordinary exams ("listen to the child's
 * chest", "look in the ears", "press on the belly") match neither gate.
 * Without `isChild` the detection is exactly as before, so a request
 * about an adult in the same room is unaffected.
 */

import { childMovementAllowed, detectSensitiveExamRequest } from "@openclinxr/shared-schemas";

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
  | "posture_not_offered"
  | "child_movement_not_allowed"
  | "sensitive_exam_not_simulated";

export type ExamRequestDetection =
  | { kind: "request"; movementId: ExamMovementId }
  | { kind: "none"; reason: ExamNoRequestReason; movementId?: ExamMovementId };

export interface ExamRequestDetectionContext {
  posture?: ExamRequestPosture | null;
  lastRaisedSide?: "left" | "right" | null;
  /** CH1: the addressed actor is a child (under 18); movement + sensitive-exam gates apply. */
  isChild?: boolean;
}

const RAISE_VERB = "(?:raise|raising|lift|lifting|hold up|holding up|put up|putting up|bring up|bringing up)";
/** "Right arm up, please" asks; "right arm up is hard" does not: nothing but a joining word may follow. */
const ARM_UP_END = String.raw`(?=\s*(?:please|now|for me)?\s*(?:$|,|\band\b|\bthen\b))`;
const REQUEST_WRAPPER =
  /\b(?:can you|could you|will you|would you|would you mind|please|i need you to|i'?d like you to|i'?d like to see you|i want you to|let'?s have you|let me see you)\b/u;
const IMPERATIVE_CLAUSE_START =
  /^\s*(?:(?:please|now|ok(?:ay)?)\s+(?:raise|lift|hold|put|bring|wave|point|lean|sit|bend|turn|look|shrug|breathe|inhale|take|show|right|left)\b|(?:go ahead and|let'?s have you|let me see you|try)\s+(?:raise|raising|lift|lifting|hold|holding|put|putting|bring|bringing|wave|waving|point|pointing|lean|leaning|sit|sitting|bend|bending|turn|turning|look|looking|shrug|shrugging|breathe|breathing|inhale|inhaling|take|taking|show)\b|(?:raise|lift|hold|put|bring|wave|point|lean|sit|bend|turn|look|shrug|breathe|inhale|take|show|right|left)\b)/u;

const STANDALONE_REFUSAL = /\b(?:do not|don't|dont)\s+move\b/u;
const NEGATION_BEFORE = /\b(?:do\s+not|don't|dont|never|no\s+need\s+to)\b[^,;]{0,40}$/u;
const PAST_AUXILIARY =
  /\b(?:did|have|has|had|were|was)\b[^,;]{0,24}\b(?:raise|raised|raising|lift|lifted|lifting|wave|waved|waving|turn|turned|turning|lean|leaned|leaning|shrug|shrugged|shrugging|point|pointed|pointing|breathe|take|took|taking)\b/u;
const PAST_TIME = /\b(?:yesterday|earlier|last night|last time|last week|just now|already)\b/u;

// PHY12 embedded-clause guards, applied to the text before the candidate verb
// inside its own clause.
const REPORTING_QUESTION =
  /\b(?:tell|telling|say|saying|describe|describing|explain|mention|report|show|let\s+me\s+know)\b[^,;]{0,48}\b(?:if|whether|what|when|where|how|why)\b/u;
const SUBORDINATE_TAIL = /\b(?:when|whenever|if|whether)\s+(?:you\s+)?$/u;
const TELL_TO_TAIL = /\b(?:tell|telling|ask|asking|instruct|get)\s+(?:\w+\s+){0,3}to\s+$/u;
const THIRD_PERSON_IN_MATCH = /\b(?:her|his|their)\s+(?:right\s+|left\s+|both\s+|other\s+)?(?:arm|hand|head|shoulders?)\b/u;
const ARTICLE_TAIL = /\b(?:the|a|an|that|this)\s+$/u;

function normalizeSentences(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’‘]/gu, "'")
    .split(/[.!?;]+/u)
    .map((part) => part.replace(/\s+/gu, " ").trim())
    .filter((part) => part.length > 0);
}

/** Clause spans inside one sentence: commas, "but", "and then", "then". */
function clauseSpans(sentence: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  const separator = /[,;]|\bbut\b|\band then\b|\bthen\b/gu;
  let start = 0;
  for (const match of sentence.matchAll(separator)) {
    const index = match.index ?? 0;
    if (index > start) spans.push({ start, end: index });
    start = index + match[0].length;
  }
  spans.push({ start, end: sentence.length });
  return spans.filter((span) => sentence.slice(span.start, span.end).trim().length > 0);
}

type Candidate =
  | { movementId: ExamMovementId; index: number; priority: number }
  | { ambiguousOtherArm: true; index: number; priority: number };

function firstIndex(sentence: string, pattern: RegExp): number {
  const match = pattern.exec(sentence);
  return match === null ? -1 : match.index;
}

/** Every pattern's first match in the sentence, as position-ordered candidates. */
function matchCandidates(sentence: string, context: ExamRequestDetectionContext): Candidate[] {
  const candidates: Candidate[] = [];
  const add = (movementId: ExamMovementId, pattern: RegExp, priority: number): void => {
    const index = firstIndex(sentence, pattern);
    if (index >= 0) candidates.push({ movementId, index, priority });
  };

  add(
    "raise-both-arms",
    new RegExp(String.raw`\b${RAISE_VERB}\s+(?:your\s+|her\s+|his\s+|their\s+)?(?:both\s+|two\s+)?(?:arms|hands)\b`, "u"),
    0,
  );

  const otherIndex = firstIndex(sentence, new RegExp(String.raw`\b${RAISE_VERB}\b[^,;]{0,24}\bother\s+(?:arm|hand)\b`, "u"));
  if (otherIndex >= 0) {
    if (context.lastRaisedSide === "right") candidates.push({ movementId: "raise-left-arm", index: otherIndex, priority: 1 });
    else if (context.lastRaisedSide === "left") candidates.push({ movementId: "raise-right-arm", index: otherIndex, priority: 1 });
    else candidates.push({ ambiguousOtherArm: true, index: otherIndex, priority: 1 });
  }

  add(
    "turn-head",
    /\b(?:turn|turning)\s+(?:your\s+)?head\b[^,;]{0,32}\b(?:left\s+and\s+right|right\s+and\s+left)\b|\b(?:turn|turning)\s+(?:your\s+)?head\b[^,;]{0,20}\bside\s+to\s+side\b|\b(?:look|looking)\s+(?:left\s+and\s+right|right\s+and\s+left|side\s+to\s+side|from\s+side\s+to\s+side)\b|\b(?:turn|turning)\s+(?:your\s+)?head\b(?![^,;]{0,24}\b(?:left|right)\b)/u,
    2,
  );

  add(
    "point-at-monitor",
    /\b(?:point|pointing)\s+(?:at|to)\s+(?:the\s+)?(?:monitor|chart|screen)\b|\bshow\s+me\s+(?:the\s+)?(?:monitor|chart|screen)\b/u,
    3,
  );

  add("lean-forward", /\b(?:lean|leaning|sit|sitting|bend|bending)\s+forward\b/u, 4);

  add(
    "turn-head-left",
    /\b(?:turn|turning)\s+(?:your\s+)?head\b[^,;]{0,24}\bleft\b|\b(?:look|looking)\s+(?:to\s+)?(?:your\s+)?left\b|\b(?:look|looking)\s+over\s+(?:your\s+)?left\s+shoulder\b/u,
    5,
  );
  add(
    "turn-head-right",
    /\b(?:turn|turning)\s+(?:your\s+)?head\b[^,;]{0,24}\bright\b|\b(?:look|looking)\s+(?:to\s+)?(?:your\s+)?right\b|\b(?:look|looking)\s+over\s+(?:your\s+)?right\s+shoulder\b/u,
    6,
  );

  add(
    "deep-breath",
    /\b(?:take|taking)\s+a\s+(?:deep\s+)?breath\b|\b(?:breathe|breathing)\s+deeply\b|\b(?:inhale|inhaling)\s+deeply\b|\bbreath\s+deeply\b|\bdeep\s+breath\b/u,
    7,
  );

  // Noun uses ("the wave of pain", "a shrug") are not the movement verb.
  const shrugIndex = firstIndex(sentence, /\b(?:shrug|shrugging)\b/u);
  if (shrugIndex > 0 && !ARTICLE_TAIL.test(sentence.slice(Math.max(0, shrugIndex - 16), shrugIndex))) {
    candidates.push({ movementId: "shrug", index: shrugIndex, priority: 8 });
  } else if (shrugIndex === 0) {
    candidates.push({ movementId: "shrug", index: shrugIndex, priority: 8 });
  }

  const waveIndex = firstIndex(sentence, /\b(?:wave|waving)\b(?!\s+of\b)/u);
  if (waveIndex >= 0 && !ARTICLE_TAIL.test(sentence.slice(Math.max(0, waveIndex - 16), waveIndex))) {
    candidates.push({ movementId: "wave", index: waveIndex, priority: 9 });
  }

  add(
    "raise-right-arm",
    new RegExp(
      String.raw`\b${RAISE_VERB}\b[^,;]{0,24}\bright\s+(?:arm|hand)\b|\b${RAISE_VERB}\s+(?:your|her|his|their)\s+right\b|\bright\s+(?:arm|hand)\s+(?:up|please)${ARM_UP_END}`,
      "u",
    ),
    10,
  );
  add(
    "raise-left-arm",
    new RegExp(
      String.raw`\b${RAISE_VERB}\b[^,;]{0,24}\bleft\s+(?:arm|hand)\b|\b${RAISE_VERB}\s+(?:your|her|his|their)\s+left\b|\bleft\s+(?:arm|hand)\s+(?:up|please)${ARM_UP_END}`,
      "u",
    ),
    11,
  );

  return candidates.sort((a, b) => a.index - b.index || a.priority - b.priority);
}

function isRequestForm(sentence: string, clauseText: string): boolean {
  return REQUEST_WRAPPER.test(sentence) || IMPERATIVE_CLAUSE_START.test(clauseText);
}

/**
 * Detect an exam movement request in one learner sentence.
 * Pure and deterministic: same text + context always gives the same answer.
 */
export function detectExamRequest(text: string, context: ExamRequestDetectionContext = {}): ExamRequestDetection {
  if (context.isChild === true && detectSensitiveExamRequest(text)) {
    return { kind: "none", reason: "sensitive_exam_not_simulated" };
  }
  let deferred: Extract<ExamRequestDetection, { kind: "none" }> | undefined;
  for (const sentence of normalizeSentences(text)) {
    const spans = clauseSpans(sentence);
    if (STANDALONE_REFUSAL.test(sentence)) deferred ??= { kind: "none", reason: "negated" };
    for (const candidate of matchCandidates(sentence, context)) {
      const span = spans.find((s) => candidate.index >= s.start && candidate.index < s.end) ?? spans[spans.length - 1];
      if (span === undefined) continue;
      const clauseText = sentence.slice(span.start, span.end);
      const beforeInClause = sentence.slice(span.start, candidate.index);
      const matchText = sentence.slice(candidate.index, span.end);

      if (THIRD_PERSON_IN_MATCH.test(matchText)) continue;
      if (REPORTING_QUESTION.test(beforeInClause) || SUBORDINATE_TAIL.test(beforeInClause) || TELL_TO_TAIL.test(beforeInClause)) {
        continue;
      }
      if (NEGATION_BEFORE.test(beforeInClause)) {
        if ("movementId" in candidate) deferred ??= { kind: "none", reason: "negated", movementId: candidate.movementId };
        else deferred ??= { kind: "none", reason: "negated" };
        continue;
      }
      // "let's have you take a breath" is a request wrapper, not the past
      // auxiliary "have": drop that phrase before the past-tense check.
      const clauseToVerb = sentence.slice(span.start, candidate.index + 12).replace(/\blet'?s\s+have\s+you\b/gu, "let you");
      if (PAST_AUXILIARY.test(clauseToVerb) || PAST_TIME.test(clauseText)) {
        if ("movementId" in candidate) deferred ??= { kind: "none", reason: "past_tense", movementId: candidate.movementId };
        continue;
      }
      if ("ambiguousOtherArm" in candidate) {
        deferred ??= { kind: "none", reason: "ambiguous_other_arm" };
        continue;
      }
      if (!isRequestForm(sentence, clauseText)) continue;
      if (candidate.movementId === "lean-forward" && context.posture === "lying") {
        return { kind: "none", reason: "posture_not_offered", movementId: "lean-forward" };
      }
      if (context.isChild === true && !childMovementAllowed(candidate.movementId)) {
        return { kind: "none", reason: "child_movement_not_allowed", movementId: candidate.movementId };
      }
      return { kind: "request", movementId: candidate.movementId };
    }
  }
  return deferred ?? { kind: "none", reason: "no_match" };
}
