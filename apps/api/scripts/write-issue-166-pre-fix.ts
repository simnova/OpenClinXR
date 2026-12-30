/**
 * Write the #166 pre-fix baseline artifact, then print the promotion report.
 *
 * Records all shipped scenarios (status / validationStage / four review flags /
 * isActivationEligible) measured through the REAL api routes and the REAL learner resolver
 * (`createApiApp` + in-process fetch + `resolveLearnerExamScenarios`), before any product edit.
 *
 * Run: pnpm --filter @openclinxr/api exec tsx scripts/write-issue-166-pre-fix.ts
 */

import { PRE_FIX_ARTIFACT_RELATIVE_PATH, writePreFixArtifact } from "@openclinxr/rest-promotion-harness";
import { createApiFetchTransport } from "../src/api-fetch-transport.js";
import { createApiAppHarnessBridge, loadLearnerScenarioResolver } from "../src/scenario-promotion-bridge.js";
import { scenarioPromotionReport } from "./scenario-promotion-report.js";

const bridge = createApiAppHarnessBridge();
const ctx = {
  ...bridge,
  loadLearnerScenarioResolver,
  wrapFetch: (dispatch: (call: { url: string; method: string; headers?: unknown; body?: unknown }) => Promise<Response> | Response) =>
    createApiFetchTransport((call) =>
      dispatch({ url: call.url, method: call.method, headers: call.headers, body: call.body }),
    ) as typeof fetch,
};

await writePreFixArtifact(ctx);
console.log(`wrote ${PRE_FIX_ARTIFACT_RELATIVE_PATH}`);
for (const line of await scenarioPromotionReport(ctx)) console.log(line);
