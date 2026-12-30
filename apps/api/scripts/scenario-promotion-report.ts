import {
  CONTROL_SCENARIO_ID,
  inspectScenarioPromotionPath,
  inspectStageZeroStaysBlocking,
  measureBankBaseline,
  PROMOTED_SCENARIO_ID,
} from "@openclinxr/rest-promotion-harness";

type PromotionContext = Parameters<typeof inspectScenarioPromotionPath>[0];

/**
 * What an operator reads to see that review still gates the exam: the shipped scenarios, one draft
 * nobody reviewed, one draft taken through its four reviews, and the same draft held at stage zero.
 * Runs against memory only; nothing is saved.
 */
export async function scenarioPromotionReport(ctx: PromotionContext): Promise<string[]> {
  const baseline = await measureBankBaseline(ctx);
  const control = baseline.scenarios.find((scenario) => scenario.scenarioId === CONTROL_SCENARIO_ID);
  const promotion = await inspectScenarioPromotionPath(ctx);
  const stuck = await inspectStageZeroStaysBlocking(ctx);
  return [
    `shipped: ${baseline.scenarioCount} scenarios, ${baseline.shippedBankApprovedCount} approved, ${baseline.activationEligibleCount} ready for an exam`,
    `unreviewed ${CONTROL_SCENARIO_ID}: queue=${control?.queueStatus} ready=${control?.isActivationEligible}`,
    ...promotion.hops.map(
      (hop) => `review by ${hop.reviewerRole}: status=${hop.persistedStatus} stage=${hop.persistedValidationStage} queue=${hop.queueStatus}`,
    ),
    `reviewed ${PROMOTED_SCENARIO_ID}: status=${promotion.after.status} ready=${promotion.afterEligible}`,
    `held at stage zero ${stuck.scenarioId}: queue=${stuck.queueStatus} blockers=${stuck.blockers.join(",")} ready=${stuck.inActivationEligibleSet}`,
  ];
}
