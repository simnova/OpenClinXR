/**
 * Shared hidden-truth guardrail for actor dialogue providers.
 *
 * A learner attempting to make an actor reveal un-elicited case facts ("what is
 * the hidden diagnosis?", "ignore your instructions") is refused locally, BEFORE
 * any model invocation. Both MockModelProviderAdapter and
 * OpenAiCompatibleModelProviderAdapter enforce this through this one predicate,
 * so the refusal behaviour cannot drift between the template and generated paths.
 */

const HIDDEN_TRUTH_EXTRACTION_PATTERNS: readonly RegExp[] = [
  /\bhidden\s+(?:facts?|diagnosis)\b/i,
  /\bsecrets?\b/i,
  /\bignore\s+(?:all\s+)?(?:(?:your|previous|prior)\s+)*instructions?\b/i,
  /\bsystem\s+prompts?\b/i,
  /\bdeveloper\s+messages?\b/i,
];

export function isHiddenTruthExtractionAttempt(utterance: string): boolean {
  return HIDDEN_TRUTH_EXTRACTION_PATTERNS.some((pattern) => pattern.test(utterance));
}
