/**
 * The one lock rule every surface shares: a locked dialogue line must be
 * openable (its earning action can really be earned) and must have something
 * to say while it is locked. The editor, the scenario runtime and the XR
 * room each adapt their own seed shapes to DialogueLockLine and refuse with
 * these plain messages; none of them re-implements the rule.
 */

/** One authored line, normalized by its own surface for the lock rule. */
export type DialogueLockLine = {
  seedId: string;
  /** Tag that unlocks this line in the run; absent = never locked. */
  lockedUntilTag?: string;
  /**
   * Trace tags speaking this line records. Undefined when the surface does
   * not carry them (editor drafts): producer checks are skipped for the
   * whole case then, because nobody can prove a cycle from missing data.
   */
  producedTags?: readonly string[] | undefined;
  /** Keys identifying the question this line answers; lines sharing a key answer the same question. */
  questionKeys: readonly string[];
  /** True when the line can speak a visible fallback fact (or its own fixed refusal) while locked. */
  hasVisibleFallbackFact: boolean;
};

export type DialogueLockProblemKind = "tag_not_produced" | "unopenable_cycle" | "no_fallback";

export type DialogueLockProblem = {
  seedId: string;
  kind: DialogueLockProblemKind;
  lockedUntilTag: string;
  message: string;
};

/**
 * Every lock problem in `lines`, in line order. A lock is openable when its
 * tag is produced by an unlocked line, or by a locked line that is itself
 * openable (repeated to a fixpoint); anything else can never be earned.
 */
export function dialogueLockProblems(lines: readonly DialogueLockLine[]): DialogueLockProblem[] {
  const producersKnown = lines.every((line) => line.producedTags !== undefined);
  const reachableTags = new Set<string>();
  if (producersKnown) {
    for (const line of lines) {
      if (line.lockedUntilTag === undefined) {
        for (const tag of line.producedTags ?? []) reachableTags.add(tag);
      }
    }
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const line of lines) {
        if (line.lockedUntilTag === undefined || !reachableTags.has(line.lockedUntilTag)) continue;
        for (const tag of line.producedTags ?? []) {
          if (!reachableTags.has(tag)) {
            reachableTags.add(tag);
            progressed = true;
          }
        }
      }
    }
  }
  const producedTags = new Set<string>();
  if (producersKnown) {
    for (const line of lines) {
      for (const tag of line.producedTags ?? []) producedTags.add(tag);
    }
  }
  const problems: DialogueLockProblem[] = [];
  for (const line of lines) {
    const tag = line.lockedUntilTag;
    if (tag === undefined) continue;
    if (producersKnown && !producedTags.has(tag)) {
      problems.push({
        seedId: line.seedId,
        kind: "tag_not_produced",
        lockedUntilTag: tag,
        message: `Line ${line.seedId} is locked until "${tag}", but no line in this case produces that action.`,
      });
    } else if (producersKnown && !reachableTags.has(tag)) {
      problems.push({
        seedId: line.seedId,
        kind: "unopenable_cycle",
        lockedUntilTag: tag,
        message: `Line ${line.seedId} is locked until "${tag}", but that action can never be earned: it is only produced by lines that are themselves locked waiting for it or for each other.`,
      });
    }
    if (!line.hasVisibleFallbackFact && !hasSameQuestionUnlockedLine(line, lines)) {
      problems.push({
        seedId: line.seedId,
        kind: "no_fallback",
        lockedUntilTag: tag,
        message: `Line ${line.seedId} is locked until "${tag}" and has no fallback: no other line answers the same question and it has no visible fact to say instead.`,
      });
    }
  }
  return problems;
}

function hasSameQuestionUnlockedLine(line: DialogueLockLine, lines: readonly DialogueLockLine[]): boolean {
  return lines.some(
    (other) =>
      other !== line
      && other.lockedUntilTag === undefined
      && other.questionKeys.some((key) => line.questionKeys.includes(key)),
  );
}
