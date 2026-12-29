export {
  type CaseEmotionPolicy,
  EmotionEngine,
  type EmotionEventKind,
  type EmotionTransition,
} from "@conversation-policy-lib/emotion";
export {
  classifyEmotionEventDetailed,
  type EmotionEventClassifierVerdict,
} from "@conversation-policy-lib/emotion";
export {
  mapEmotionPerformance,
  stripProviderMarkup,
} from "@conversation-policy-lib/emotion";
export {
  buildHistoryTakingCoverageSpec,
  domainsForTraceTag,
  initialHistoryTakingCoverageState,
  updateHistoryTakingCoverage,
} from "./history-coverage.js";
export {
  type LearnerSttBargeInRecord,
  resolveLearnerBargeInFromStt,
} from "@conversation-policy-lib/turn-taking";
export {
  type ArbitrateTurnTakingInput,
  arbitrateTurnTaking,
} from "@conversation-policy-lib/turn-taking";
export type {
  ActorTurnInProgress,
  BargeInContext,
  BargeInOutcome,
  BargeInResolution,
  HistoryTakingCoverageSpec,
  HistoryTakingCoverageState,
  LearnerBargeInInput,
  TurnCancellationDirective,
  TurnTakingDecision,
} from "@conversation-policy-lib/turn-taking";

import type { Scenario } from "@openclinxr/shared-schemas";
import { resolveLearnerBargeIn } from "@conversation-policy-lib/turn-taking";
import {
  type EmotionTransition,
  type EmotionTransitionInput,
  resolveEmotionTransition,
} from "@conversation-policy-lib/emotion";
import {
  buildHistoryTakingCoverageSpec,
  initialHistoryTakingCoverageState,
  updateHistoryTakingCoverage,
} from "./history-coverage.js";
import {
  type ArbitrateTurnTakingInput,
  arbitrateTurnTaking,
} from "@conversation-policy-lib/turn-taking";
import type {
  ActorTurnInProgress,
  BargeInResolution,
  HistoryTakingCoverageSpec,
  HistoryTakingCoverageState,
  HistoryTakingCoverageUpdateInput,
  HistoryTakingCoverageUpdateResult,
  LearnerBargeInInput,
  TurnTakingDecision,
} from "@conversation-policy-lib/turn-taking";

/**
 * Optional injectable conversation policy surface for ScenarioRuntime.
 * Pure deterministic functions; no network, no paid LLM.
 */
export type ConversationPolicy = {
  arbitrateTurnTaking(input: ArbitrateTurnTakingInput): TurnTakingDecision;
  resolveLearnerBargeIn(
    inProgress: ActorTurnInProgress | null | undefined,
    bargeInInput: LearnerBargeInInput,
  ): BargeInResolution;
  buildHistoryTakingCoverageSpec(
    scenario: Pick<Scenario, "scenarioId" | "requiredTraceTags">,
  ): HistoryTakingCoverageSpec;
  initialHistoryTakingCoverageState(spec: HistoryTakingCoverageSpec): HistoryTakingCoverageState;
  updateHistoryTakingCoverage(
    prevState: HistoryTakingCoverageState,
    input: HistoryTakingCoverageUpdateInput,
    spec?: HistoryTakingCoverageSpec,
  ): HistoryTakingCoverageUpdateResult;
  resolveEmotionTransition(input: EmotionTransitionInput): EmotionTransition;
};

export function createDefaultConversationPolicy(): ConversationPolicy {
  return {
    arbitrateTurnTaking,
    resolveLearnerBargeIn,
    buildHistoryTakingCoverageSpec,
    initialHistoryTakingCoverageState,
    updateHistoryTakingCoverage,
    resolveEmotionTransition,
  };
}
