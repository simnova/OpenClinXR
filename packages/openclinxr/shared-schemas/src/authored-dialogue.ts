import { normalizeUtterance, quotesHiddenFact } from "@openclinxr/spoken-text";
import type { Scenario } from "./schema-types.js";

/** Trace tags the exam room writes itself. */
const ROOM_TAGS = new Set(["utterance_unmatched", "speech_low_confidence"]);

/**
 * The exam room refuses to start on any of these, so a case is refused here
 * first, where its author and reviewers can read why. No sentence repeats a
 * hidden fact.
 */
export function authoredDialogueErrors({ actors, dialogue }: Pick<Scenario, "actors" | "dialogue">): string[] {
  if (!dialogue) return [];
  const names = new Map(actors.map((actor) => [actor.actorId, actor.displayName]));
  const hiddenFacts = actors.flatMap((actor) => actor.hiddenFacts ?? []);
  const seen = new Set<string>();
  const errors = dialogue.seeds.flatMap((seed, index) => {
    const reply = `Dialogue reply ${index + 1} (${names.get(seed.actorId) ?? "speaker not in the case"})`;
    const repeated = seen.has(seed.seedId);
    seen.add(seed.seedId);
    return [
      ...(names.has(seed.actorId) ? [] : [`${reply} belongs to someone who is no longer in the case. Remove it or bring the person back.`]),
      ...(quotesHiddenFact(seed.caption, hiddenFacts)
        ? [`${reply} says a fact the case keeps hidden. Reword the reply, or take the fact off the hidden list.`]
        : []),
      ...(seed.utterancePhrases.some((phrase) => normalizeUtterance(phrase) === "")
        ? [`${reply} has a question with no words in it.`]
        : []),
      ...(repeated ? [`${reply} repeats the ID "${seed.seedId}".`] : []),
      ...(seed.expectedTraceTags.some((tag) => ROOM_TAGS.has(tag) || tag.trim() === "")
        ? [`${reply} uses a topic name the exam room keeps for itself.`]
        : []),
    ];
  });
  if (dialogue.utteranceFallback && quotesHiddenFact(dialogue.utteranceFallback.line, hiddenFacts)) {
    errors.push("The caption for unmatched questions says a fact the case keeps hidden. Reword it.");
  }
  return errors;
}
