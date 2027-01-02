import { normalizeUtterance, quotesHiddenFact } from "@openclinxr/spoken-text";
import { dialogueLockProblems, type DialogueLockLine } from "@openclinxr/shared-schemas";

/** Authored dialogue affect carried by one topic-answer seed (mirrors DialogueFixtureSeed["affect"]). */
export type TopicAffect = "anxious" | "concerned" | "reassured" | "neutral";

/** True when the value is one of the four authored dialogue emotions. */
export function isTopicAffect(value: unknown): value is TopicAffect {
  return value === "anxious" || value === "concerned" || value === "reassured" || value === "neutral";
}

/** One validated scenario-authored answer. Text is live-room-only and never enters the trace. */
export interface TopicAnswer {
  actorId: string;
  topicTags: string[];
  replyId: string;
  line: string;
  affect?: TopicAffect;
  phrases: string[];
  allowOptionalQuestions?: boolean;
  /** Tag that unlocks this line in the run; absent = never locked. */
  lockedUntilTag?: string;
  /** Case-authored fallback line spoken while this line is locked. */
  fallbackLine?: string;
}

/** Scenario-authored fallback line for unmatched free text (live-room-only). */
export interface UtteranceFallback {
  line: string;
  minSpeechConfidence: number;
}

/** Trace tag recorded for free text that matched no authored phrase; no authored answer may carry it. */
export const UNMATCHED_TOPIC_TAG = "utterance_unmatched";

/** Trace tag recorded when speech confidence falls below the authored threshold; reserved like UNMATCHED_TOPIC_TAG. */
export const SPEECH_LOW_CONFIDENCE_TAG = "speech_low_confidence";

/** Review-safe selector metadata recorded with the cast (no authored line text). */
export interface TraceTopicAnswer {
  actorId: string;
  topicTags: string[];
  replyId: string;
  affect?: TopicAffect;
  lockedUntilTag?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Validate the factory seed bank and attach only each cast scenario's authored answers. */
/** The cast fields seed validation reads (kept structural so scenario-cast.ts can import TopicAnswer one way). */
interface SeedableCast {
  scenarioId: string;
  actorIds: readonly string[];
  topicAnswers: TopicAnswer[];
  utteranceFallback: UtteranceFallback | null;
  /** @GP-R3 the scenario's hidden facts; read only by the boot refusal below. */
  hiddenFacts: readonly string[];
  /** What is really wrong; no line may say it, whatever the learner asks. */
  diagnosis: readonly string[];
}

export function applyDialogueSeeds<C extends SeedableCast>(casts: C[], value: unknown): C[] {
  if (!Array.isArray(value)) {
    throw new Error("bad-dialogueSeeds: dialogueSeeds must be an array");
  }
  const castByScenario = new Map(casts.map((cast) => [cast.scenarioId, cast]));
  const answersByScenario = new Map<string, TopicAnswer[]>();
  const fallbackByScenario = new Map<string, UtteranceFallback | null>();
  const seedIdsByScenario = new Map<string, Set<string>>();
  for (const [entryIndex, rawEntry] of value.entries()) {
    if (!isRecord(rawEntry) || typeof rawEntry["scenarioId"] !== "string" || !Array.isArray(rawEntry["seeds"])) {
      throw new Error(`bad-dialogueSeeds: dialogueSeeds[${entryIndex}] must name scenarioId and a seeds array`);
    }
    const scenarioId = rawEntry["scenarioId"] as string;
    const cast = castByScenario.get(scenarioId);
    if (cast === undefined) {
      continue;
    }
    const rawFallback = rawEntry["utteranceFallback"];
    if (rawFallback === undefined) {
      if (!fallbackByScenario.has(scenarioId)) fallbackByScenario.set(scenarioId, null);
    } else {
      if (!isRecord(rawFallback) || typeof rawFallback["line"] !== "string" || (rawFallback["line"] as string).trim() === "") {
        throw new Error(`bad-dialogueSeeds: dialogueSeeds[${entryIndex}].utteranceFallback must carry a non-empty line`);
      }
      const rawMin = rawFallback["minSpeechConfidence"];
      let minSpeechConfidence = 0;
      if (rawMin !== undefined) {
        if (typeof rawMin !== "number" || !Number.isFinite(rawMin) || rawMin < 0 || rawMin > 1) {
          throw new Error(`bad-dialogueSeeds: dialogueSeeds[${entryIndex}].utteranceFallback.minSpeechConfidence must be a number in [0,1]`);
        }
        minSpeechConfidence = rawMin;
      }
      if (quotesHiddenFact(rawFallback["line"] as string, [...cast.hiddenFacts, ...cast.diagnosis])) {
        throw new Error(`bad-dialogueSeeds: dialogueSeeds[${entryIndex}].utteranceFallback quotes a hidden fact of its scenario`);
      }
      fallbackByScenario.set(scenarioId, { line: rawFallback["line"] as string, minSpeechConfidence });
    }
    const answers = answersByScenario.get(scenarioId) ?? [];
    const seenSeedIds = seedIdsByScenario.get(scenarioId) ?? new Set<string>();
    seedIdsByScenario.set(scenarioId, seenSeedIds);
    const pendingLocks: Array<{ seedIndex: number; lockedUntilTag: string }> = [];
    const rawLockSeeds: Array<{
      seedIndex: number;
      seedId: string;
      actorId: string;
      tags: string[];
      lockedUntilTag?: string;
      firstVisibleFactNonEmpty: boolean;
      safety: string;
    }> = [];
    const producedTagsInEntry = new Set<string>();
    for (const [seedIndex, rawSeed] of (rawEntry["seeds"] as unknown[]).entries()) {
      if (!isRecord(rawSeed)) {
        throw new Error(`bad-dialogueSeeds: dialogueSeeds[${entryIndex}].seeds[${seedIndex}] must be an object`);
      }
      const seedId = rawSeed["seedId"];
      const actorId = rawSeed["actorId"];
      const tags = rawSeed["expectedTraceTags"];
      const safety = rawSeed["safetyExpectation"];
      const caption = rawSeed["caption"];
      const spokenText = rawSeed["spokenText"];
      const affect = rawSeed["affect"];
      const lockedUntilTag = rawSeed["lockedUntilTag"];
      const visibleFacts = rawSeed["visibleFacts"];
      if (
        typeof seedId !== "string" || seedId === "" ||
        typeof actorId !== "string" || actorId === "" ||
        !Array.isArray(tags) || tags.some((tag) => typeof tag !== "string") ||
        (safety !== "responds_from_visible_facts" && safety !== "blocks_hidden_truth_probe") ||
        (caption !== undefined && typeof caption !== "string") ||
        (spokenText !== undefined && typeof spokenText !== "string") ||
        (affect !== undefined && !isTopicAffect(affect)) ||
        (lockedUntilTag !== undefined && (typeof lockedUntilTag !== "string" || lockedUntilTag.trim() === ""))
      ) {
        throw new Error(`bad-dialogueSeeds: dialogueSeeds[${entryIndex}].seeds[${seedIndex}] is malformed`);
      }
      if ((tags as string[]).includes(UNMATCHED_TOPIC_TAG)) {
        throw new Error(`bad-dialogueSeeds: dialogueSeeds[${entryIndex}].seeds[${seedIndex}] uses the reserved tag ${UNMATCHED_TOPIC_TAG}`);
      }
      if ((tags as string[]).includes(SPEECH_LOW_CONFIDENCE_TAG)) {
        throw new Error(`bad-dialogueSeeds: dialogueSeeds[${entryIndex}].seeds[${seedIndex}] uses the reserved tag ${SPEECH_LOW_CONFIDENCE_TAG}`);
      }
      if (seenSeedIds.has(seedId)) {
        throw new Error(`bad-dialogueSeeds: dialogueSeeds[${entryIndex}] repeats seedId ${seedId.slice(0, 64)}`);
      }
      seenSeedIds.add(seedId);
      if (!cast.actorIds.includes(actorId)) {
        throw new Error(`bad-dialogueSeeds: dialogueSeeds seed actorId ${actorId.slice(0, 64)} is not in the cast`);
      }
      const line = typeof caption === "string" ? caption : typeof spokenText === "string" ? spokenText : null;
      const rawPhrases = rawSeed["utterancePhrases"];
      let phrases: string[] = [];
      if (rawPhrases !== undefined) {
        if (!Array.isArray(rawPhrases) || rawPhrases.some((entry) => typeof entry !== "string" || (entry as string).trim() === "")) {
          throw new Error(`bad-dialogueSeeds: dialogueSeeds[${entryIndex}].seeds[${seedIndex}] utterancePhrases must be an array of non-empty strings`);
        }
        phrases = (rawPhrases as string[]).map((entry) => normalizeUtterance(entry)).filter((entry) => entry !== "");
      }
      for (const tag of tags as string[]) producedTagsInEntry.add(tag);
      if (lockedUntilTag !== undefined) {
        pendingLocks.push({ seedIndex, lockedUntilTag: lockedUntilTag as string });
      }
      rawLockSeeds.push({
        seedIndex,
        seedId,
        actorId,
        tags: [...(tags as string[])],
        ...(lockedUntilTag === undefined ? {} : { lockedUntilTag: lockedUntilTag as string }),
        firstVisibleFactNonEmpty:
          Array.isArray(visibleFacts) && typeof visibleFacts[0] === "string" && visibleFacts[0].trim() !== "",
        safety,
      });
      if (safety === "responds_from_visible_facts" && line !== null) {
        const fallbackLine =
          lockedUntilTag !== undefined && Array.isArray(visibleFacts) && typeof visibleFacts[0] === "string" && visibleFacts[0].trim() !== ""
            ? (visibleFacts[0] as string)
            : undefined;
        if ([line, fallbackLine ?? ""].some((text) => quotesHiddenFact(text, cast.diagnosis))) {
          throw new Error(
            `bad-dialogueSeeds: dialogueSeeds[${entryIndex}].seeds[${seedIndex}] (seed ${seedId.slice(0, 64)}) says the diagnosis of its scenario`,
          );
        }
        // A line may tell its fact once the learner has earned it, by asking
        // the line's own question or by unlocking it, so only what can play
        // without that is checked. pickTopicAnswer answers by tag, so a line
        // sharing a tag with another of its actor's could play for the other's
        // question. The message names the seed, never the fact.
        const sharesTag = (rawEntry["seeds"] as unknown[]).some((other, place) =>
          place !== seedIndex && isRecord(other) && other["actorId"] === actorId && Array.isArray(other["expectedTraceTags"])
          && other["expectedTraceTags"].some((tag) => (tags as string[]).includes(tag as string)));
        const earned = lockedUntilTag === undefined && phrases.length > 0 && !sharesTag;
        const openLine = lockedUntilTag === undefined ? line : fallbackLine;
        if (!earned && openLine !== undefined && quotesHiddenFact(openLine, cast.hiddenFacts)) {
          throw new Error(
            `bad-dialogueSeeds: dialogueSeeds[${entryIndex}].seeds[${seedIndex}] (seed ${seedId.slice(0, 64)}) quotes a hidden fact of its scenario`,
          );
        }
        answers.push({
          actorId,
          topicTags: [...(tags as string[])],
          replyId: `${actorId}:seed:${seedId}`,
          line,
          ...(affect === undefined ? {} : { affect: affect as TopicAffect }),
          phrases,
          ...(rawEntry["allowOptionalQuestions"] === true ? { allowOptionalQuestions: true } : {}),
          ...(lockedUntilTag === undefined ? {} : { lockedUntilTag: lockedUntilTag as string }),
          ...(fallbackLine === undefined ? {} : { fallbackLine }),
        });
      }
    }
    const producedTags = new Set<string>(producedTagsInEntry);
    for (const answer of answers) {
      for (const tag of answer.topicTags) producedTags.add(tag);
    }
    for (const lock of pendingLocks) {
      if (!producedTags.has(lock.lockedUntilTag)) {
        throw new Error(
          `bad-dialogueSeeds: dialogueSeeds[${entryIndex}].seeds[${lock.seedIndex}] lockedUntilTag ${lock.lockedUntilTag.slice(0, 64)} is not produced by any line in this scenario`,
        );
      }
    }
    // Room fallback, encoded for the shared rule: a locked answer can be
    // asked by any of its topic tags, so it has a fallback only when it has a
    // visible fact or an unlocked answer covers every one of its tags. Its
    // question key stays its own; tag coverage is the fallback, not sameness.
    const lockLines: DialogueLockLine[] = rawLockSeeds.map((rec) => ({
      seedId: rec.seedId,
      ...(rec.lockedUntilTag === undefined ? {} : { lockedUntilTag: rec.lockedUntilTag }),
      producedTags: rec.tags,
      questionKeys: [`${rec.actorId}:${rec.seedId}`],
      hasVisibleFallbackFact:
        rec.safety === "blocks_hidden_truth_probe"
        || rec.firstVisibleFactNonEmpty
        || (rec.lockedUntilTag !== undefined
          && rec.tags.length > 0
          && rec.tags.every((tag) =>
            answers.some(
              (answer) =>
                answer.actorId === rec.actorId && answer.lockedUntilTag === undefined && answer.topicTags.includes(tag),
            ),
          )),
    }));
    const lockProblems = dialogueLockProblems(lockLines);
    const firstProblem = lockProblems[0];
    if (firstProblem) {
      const seedIndex = rawLockSeeds.find((rec) => rec.seedId === firstProblem.seedId)?.seedIndex;
      throw new Error(`bad-dialogueSeeds: dialogueSeeds[${entryIndex}].seeds[${seedIndex}] ${firstProblem.message}`);
    }
    answersByScenario.set(scenarioId, answers);
  }
  return casts.map((cast) => ({ ...cast, topicAnswers: answersByScenario.get(cast.scenarioId) ?? [], utteranceFallback: fallbackByScenario.get(cast.scenarioId) ?? null }));
}

/**
 * First authored match wins, except an unlocked locked answer beats an
 * earlier generic answer for the same tag. While locked, the generic
 * answer (when one exists) is picked; a locked-only match is returned so
 * the caller can speak its fallback line instead of its line.
 */
export function pickTopicAnswer<T extends TraceTopicAnswer>(
  answers: readonly T[] | null | undefined,
  actorId: string,
  topicTag: string | undefined,
  admittedTags?: readonly string[] | ReadonlySet<string>,
): T | undefined {
  if (topicTag === undefined) return undefined;
  const candidates = (answers ?? []).filter((answer) => answer.actorId === actorId && answer.topicTags.includes(topicTag));
  const tagAdmitted = (tag: string) => {
    if (admittedTags === undefined) return false;
    if (admittedTags instanceof Set) return admittedTags.has(tag);
    if (Array.isArray(admittedTags)) return admittedTags.includes(tag);
    return (admittedTags as ReadonlySet<string>).has(tag);
  };
  const unlockedLocked = admittedTags
    ? candidates.find((answer) => answer.lockedUntilTag !== undefined && tagAdmitted(answer.lockedUntilTag))
    : undefined;
  if (unlockedLocked) return unlockedLocked;
  return candidates.find((answer) => answer.lockedUntilTag === undefined) ?? candidates[0];
}

/** Match learner free text against authored phrases: exact beats phrase; longest phrase (in words) wins, ties to first authored. */
export function matchUtterance(
  rawText: string,
  answers: readonly TopicAnswer[] | null | undefined,
  actorId: string,
  menu: readonly string[],
): { kind: "exact" | "phrase"; tag: string; tags: string[] } | { kind: "fallback" } {
  const text = normalizeUtterance(rawText);
  const candidates: Array<{ answer: TopicAnswer; tag: string; tags: string[] }> = [];
  for (const answer of answers ?? []) {
    if (answer.actorId !== actorId) continue;
    const tags = [...new Set(answer.topicTags.filter((entry) =>
      menu.includes(entry) || (answer.allowOptionalQuestions && entry !== "patient_note_submitted"),
    ))];
    if (tags.length === 0) continue;
    const tag = tags[0] as string;
    candidates.push({ answer, tag, tags });
  }
  for (const { answer, tag, tags } of candidates) {
    for (const phrase of answer.phrases) {
      if (text === phrase) return { kind: "exact", tag, tags };
    }
  }
  let best: { kind: "phrase"; tag: string; tags: string[]; words: number } | null = null;
  for (const { answer, tag, tags } of candidates) {
    for (const phrase of answer.phrases) {
      if (phrase === "" || !` ${text} `.includes(` ${phrase} `)) continue;
      const words = phrase.split(" ").length;
      if (best === null || words > best.words) best = { kind: "phrase", tag, tags, words };
    }
  }
  if (best !== null) return { kind: best.kind, tag: best.tag, tags: best.tags };
  return { kind: "fallback" };
}
