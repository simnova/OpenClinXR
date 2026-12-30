import type { FrozenCaseSeed } from "@scenario-runtime-lib/branch-scheduler";
import { dialogueLockProblems, type DialogueLockLine } from "@openclinxr/shared-schemas";
import type { BranchSchedulingComposition } from "./runtime-types.js";

export const LOCKED_DIALOGUE_POLICY_VERSION = "branch-policy-v1";

/** One authored line shape the lock compiler reads (structural, from the dialogue seed). */
export type LockCompilerSeed = {
  seedId: string;
  actorId: string;
  expectedTraceTags: readonly string[];
  lockedUntilTag?: string;
  learnerUtterance?: string;
  visibleFacts?: readonly string[];
  safetyExpectation?: string;
};

function lockLineForSeed(seed: LockCompilerSeed): DialogueLockLine {
  return {
    seedId: seed.seedId,
    ...(seed.lockedUntilTag !== undefined ? { lockedUntilTag: seed.lockedUntilTag } : {}),
    producedTags: seed.expectedTraceTags,
    questionKeys: [`${seed.actorId}\n${seed.learnerUtterance ?? ""}`],
    hasVisibleFallbackFact:
      seed.safetyExpectation === "blocks_hidden_truth_probe"
      || (seed.visibleFacts?.some((fact) => fact.trim() !== "") ?? false),
  };
}

/**
 * Compile a case's locked dialogue lines into branch-scheduler transitions:
 * one frozen seed and state per lock, each with a single `tag_admitted`
 * transition from `stem`. Per-lock seeds keep the compile linear in the
 * number of locks and let locks open in any order: every evaluation folds
 * the whole admitted prefix, so an earning action counts whenever it
 * happened, and two locks on one action both open on that one evaluation.
 * Cue payloads carry only the seed id and tag, never line text. Returns
 * undefined when no line is locked. Throws the shared lock rule's plain
 * refusal when a lock can never open or has no fallback.
 */
export function compileBranchSchedulingFromLockedSeeds(input: {
  scenarioId: string;
  scenarioVersion: number;
  seeds: readonly LockCompilerSeed[];
}): BranchSchedulingComposition | undefined {
  const locks = input.seeds.filter((seed) => seed.lockedUntilTag !== undefined);
  if (locks.length === 0) {
    return undefined;
  }
  const problems = dialogueLockProblems(input.seeds.map(lockLineForSeed));
  if (problems.length > 0) {
    throw new Error(problems[0]?.message ?? "A locked line in this case cannot open.");
  }
  return {
    policyVersion: LOCKED_DIALOGUE_POLICY_VERSION,
    seedForSession: ({ stationRunId, scenarioId }): FrozenCaseSeed[] =>
      locks.map((lock) => ({
        seedId: `case-seed-${scenarioId}-lock-${lock.seedId}-v1`,
        scenarioId,
        stationRunId,
        caseRevision: `${input.scenarioId}@v${input.scenarioVersion}`,
        policyVersion: LOCKED_DIALOGUE_POLICY_VERSION,
        initialBranchId: "stem",
        hiddenTruthFingerprint: `locks:${lock.seedId}`,
        transitions: [
          {
            transitionId: `t_unlock_${lock.seedId}`,
            fromBranchId: "stem",
            toBranchId: `unlocked_${lock.seedId}`,
            priority: 1,
            predicates: [
              { predicateId: `p_unlock_${lock.seedId}`, kind: "tag_admitted" as const, tag: lock.lockedUntilTag as string },
            ],
            environmentCue: { cueId: "hold_environment", kind: "environment" as const, payload: {} },
            actorCue: {
              cueId: `unlock_${lock.seedId}`,
              kind: "actor" as const,
              actorId: lock.actorId,
              payload: { seedId: lock.seedId, lockedUntilTag: lock.lockedUntilTag as string },
            },
            hiddenFromLearner: true,
          },
        ],
      })),
  };
}
