import { normalizeUtterance, quotesHiddenFact } from "@openclinxr/spoken-text";
import type { Scenario } from "./schema-types.js";

/** Trace tags the exam room writes itself. */
const ROOM_TAGS = new Set(["utterance_unmatched", "speech_low_confidence"]);

/**
 * The exam room refuses to start on any of these, so a case is refused here
 * first, where its author and reviewers can read why. No sentence repeats a
 * hidden fact or the diagnosis.
 *
 * A patient may tell a hidden fact when asked, so a reply may say one. The
 * room answers by topic, so that reply needs a topic no other reply of
 * theirs has, or a different question could bring it out. The patient does not know the diagnosis, so
 * nobody says that.
 */
export function authoredDialogueErrors({ title, actors, clinical, dialogue }: Pick<Scenario, "title" | "actors" | "clinical" | "dialogue">): string[] {
  const diagnosis = clinical?.diagnosis ?? [];
  const openings = [
    ...(quotesHiddenFact(title, diagnosis) ? ["The case title gives away the diagnosis, and learners see the title. Name the symptom instead."] : []),
    ...actors.flatMap((actor) => [
      ...(quotesHiddenFact(actor.openingUtterance ?? "", diagnosis)
        ? [`The first sentence ${actor.displayName} says gives away the diagnosis. Have them describe what they feel or noticed instead.`]
        : []),
      ...(actor.bodyMechanics?.touchResponses ?? []).flatMap((touch) => quotesHiddenFact(touch.dialogueLine, diagnosis)
        ? [`What ${actor.displayName} says when touched gives away the diagnosis. Have them describe what they feel instead.`]
        : []),
    ]),
  ];
  if (!dialogue) return openings;
  const names = new Map(actors.map((actor) => [actor.actorId, actor.displayName]));
  const hiddenFacts = actors.flatMap((actor) => actor.hiddenFacts ?? []);
  const seen = new Set<string>();
  const errors = dialogue.seeds.flatMap((seed, index) => {
    const reply = `Dialogue reply ${index + 1} (${names.get(seed.actorId) ?? "speaker not in the case"})`;
    const repeated = seen.has(seed.seedId);
    seen.add(seed.seedId);
    return [
      ...(names.has(seed.actorId) ? [] : [`${reply} belongs to someone who is no longer in the case. Remove it or bring the person back.`]),
      ...(quotesHiddenFact(seed.caption, diagnosis)
        ? [`${reply} gives away the diagnosis. Have them describe what they feel or noticed instead.`]
        : []),
      ...(quotesHiddenFact(seed.caption, hiddenFacts) && dialogue.seeds.some((other, place) =>
        place !== index && other.actorId === seed.actorId && other.expectedTraceTags.some((tag) => seed.expectedTraceTags.includes(tag)))
        ? [`${reply} tells a fact kept until asked, but shares a topic with another reply, so a different question could bring it out. Give it a topic of its own.`]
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
  if (dialogue.utteranceFallback && quotesHiddenFact(dialogue.utteranceFallback.line, [...hiddenFacts, ...diagnosis])) {
    errors.push("The caption for unmatched questions says a fact the case keeps hidden. Reword it.");
  }
  return [...openings, ...errors];
}
