import type { DialogueFixtureSeed } from "./ed-chest-pain-mod.js";
import { pediatricAsthmaDialogueSeeds, pediatricAsthmaScenario } from "./pediatric-asthma.js";

export const PEDS_ASTHMA_SCENARIO_ID = "peds_asthma_parent_anxiety_v1";

export const PEDS_CREDIBILITY_VETO_ROLES = ["pediatrician", "psychometrician", "simulation_qa"] as const;

export type AuthoredDialogueAffect = NonNullable<DialogueFixtureSeed["affect"]>;

/**
 * One persisted Peds utterance record. Exactly one identifier (seedId or planId)
 * binds speaker, spokenText, caption, and affect. Keyword-affect fallback is not
 * a source of truth for these fields.
 */
export type AuthoredUtteranceRecord = {
  authoredBindingId: string;
  bindingKind: "seed" | "plan";
  speakerActorId: string;
  spokenText: string;
  caption: string;
  affect: AuthoredDialogueAffect;
  seedId?: string;
  planId?: string;
};

export function keywordAffectFallbackFromText(text: string): string {
  const normalized = text.toLowerCase();
  if (normalized.includes("worried") || normalized.includes("anxious")) {
    return "anxious";
  }
  if (normalized.includes("urgent") || normalized.includes("escalating")) {
    return "urgent";
  }
  if (normalized.includes("focused")) {
    return "focused";
  }
  return "neutral";
}

/** Authored affect wins; keyword/demeanor inference never overrides it. */
export function affectForAuthoredRecord(
  authoredAffect: AuthoredDialogueAffect,
  _keywordFallback: string,
): AuthoredDialogueAffect {
  void _keywordFallback;
  return authoredAffect;
}

export function pedsCastActorIds(): readonly string[] {
  return pediatricAsthmaScenario.actors.map((actor) => actor.actorId);
}

export function firstNameFromDisplayName(displayName: string): string {
  return displayName.trim().split(/\s+/u)[0] ?? "";
}

export function resolveAuthoredUtteranceRecord(input: {
  scenarioId: string;
  actorId?: string;
  learnerUtterance?: string;
  traceTags?: readonly string[];
  seedId?: string;
  planId?: string;
  /**
   * Seed ids unlocked in this run. When present, a locked seed outside the
   * list records its first visible fact as the spoken fallback line.
   */
  unlockedSeedIds?: readonly string[];
}): AuthoredUtteranceRecord | undefined {
  const seeds = seedsForScenario(input.scenarioId);
  if (seeds.length === 0) {
    return undefined;
  }
  const record = (seed: DialogueFixtureSeed, kind: "seed" | "plan" = "seed") =>
    recordFromSeed(seed, kind, input.unlockedSeedIds);

  const bySeedId = input.seedId
    ? seeds.find((seed) => seed.seedId === input.seedId)
    : undefined;
  if (bySeedId) {
    return record(bySeedId);
  }

  const planSeedId = planIdToSeedId(input.planId);
  if (planSeedId) {
    const byPlan = seeds.find((seed) => seed.seedId === planSeedId);
    if (byPlan) {
      return record(byPlan, "plan");
    }
  }

  const addressed = addressedSeed(seeds, input.scenarioId, input.learnerUtterance);
  if (addressed) {
    return record(addressed);
  }

  const byActorAndTag = matchSeedByActorAndTag(seeds, input.actorId, input.traceTags);
  if (byActorAndTag) {
    return record(byActorAndTag);
  }

  if (input.actorId) {
    const byActor = seeds.find(
      (seed) => seed.actorId === input.actorId && seed.safetyExpectation !== "blocks_hidden_truth_probe",
    );
    if (byActor) {
      return record(byActor);
    }
  }

  return undefined;
}

export function learnerVisibleAuthoredCaption(record: AuthoredUtteranceRecord, displayName: string): string {
  const name = displayName.trim() || record.speakerActorId;
  return `${name}: ${record.caption}`;
}

function seedsForScenario(scenarioId: string): readonly DialogueFixtureSeed[] {
  if (scenarioId === PEDS_ASTHMA_SCENARIO_ID) {
    return pediatricAsthmaDialogueSeeds;
  }
  return [];
}

function recordFromSeed(
  seed: DialogueFixtureSeed,
  bindingKind: "seed" | "plan" = "seed",
  unlockedSeedIds?: readonly string[],
): AuthoredUtteranceRecord | undefined {
  const lockedOut =
    seed.lockedUntilTag !== undefined && unlockedSeedIds !== undefined && !unlockedSeedIds.includes(seed.seedId);
  const spokenText = (lockedOut ? seed.visibleFacts[0]?.trim() : seed.spokenText?.trim()) || undefined;
  const affect = seed.affect;
  if (!spokenText || !affect) {
    return undefined;
  }
  const caption = lockedOut ? spokenText : seed.caption?.trim() || spokenText;
  const planId = `plan:${seed.seedId}`;
  return {
    // A locked-out fallback record names no seed: the binding id is what
    // learner-readable traces carry, and the seed id must not appear before
    // the line is earned. Faculty still see the unlock in branch decisions.
    authoredBindingId: lockedOut ? `${seed.actorId}:fallback` : bindingKind === "plan" ? planId : seed.seedId,
    bindingKind,
    speakerActorId: seed.actorId,
    spokenText,
    caption,
    affect,
    ...(lockedOut ? {} : { seedId: seed.seedId, planId }),
  };
}

function planIdToSeedId(planId: string | undefined): string | undefined {
  if (!planId?.startsWith("plan:")) {
    return undefined;
  }
  const seedId = planId.slice("plan:".length);
  return seedId.length > 0 ? seedId : undefined;
}

function addressedSeed(
  seeds: readonly DialogueFixtureSeed[],
  scenarioId: string,
  learnerUtterance: string | undefined,
): DialogueFixtureSeed | undefined {
  const utterance = learnerUtterance?.toLowerCase() ?? "";
  if (!utterance) {
    return undefined;
  }
  const actors = scenarioId === PEDS_ASTHMA_SCENARIO_ID ? pediatricAsthmaScenario.actors : [];
  for (const actor of actors) {
    const firstName = firstNameFromDisplayName(actor.displayName).toLowerCase();
    if (!firstName || !utterance.includes(firstName)) {
      continue;
    }
    return seeds.find(
      (seed) => seed.actorId === actor.actorId && seed.safetyExpectation !== "blocks_hidden_truth_probe",
    );
  }
  return undefined;
}

function matchSeedByActorAndTag(
  seeds: readonly DialogueFixtureSeed[],
  actorId: string | undefined,
  traceTags: readonly string[] | undefined,
): DialogueFixtureSeed | undefined {
  if (!traceTags || traceTags.length === 0) {
    return undefined;
  }
  return seeds.find((seed) => {
    if (seed.safetyExpectation === "blocks_hidden_truth_probe") {
      return false;
    }
    if (actorId && seed.actorId !== actorId) {
      return false;
    }
    return seed.expectedTraceTags.some((tag) => traceTags.includes(tag));
  });
}
