/**
 * CH1 approval blocks: the model-proposal approve route and the faculty
 * GraphQL review submit both refuse approval while any child-safety rule
 * is broken (saving only warns). Uses the shipped pediatric asthma case,
 * which breaks CH1.R3/R7/R8 today and is not edited by this card.
 */
import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { signAuthToken } from "../test/test-auth-token.js";
import { pediatricAsthmaScenario } from "@openclinxr/scenario-fixtures/pediatric-asthma";
import type { Scenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import { ApiApplication } from "./api-application.js";
import type { ApiPersistenceSink, ApiScenarioReviewDecisionRecord } from "./api-types.js";
import { routeById } from "./route-catalog.js";
import { registerAdminGraphqlRoutes } from "./routes/admin-graphql-routes.js";
import { registerAuthoringRoutes } from "./routes/authoring-routes.js";
import { authoredScenarioContentIdentity } from "./scenario-review-promotion.js";

const PROPOSALS_PATH = "/internal/scenario-proposals";
const NOW = "2026-12-27T12:00:00.000Z";

function memoryAuthored(): ApiPersistenceSink & {
  stored: Map<string, Scenario>;
  decisions: ApiScenarioReviewDecisionRecord[];
} {
  const stored = new Map<string, Scenario>();
  const decisions: ApiScenarioReviewDecisionRecord[] = [];
  return {
    stored,
    decisions,
    saveAuthoredScenario: (scenario) => {
      stored.set(`${scenario.scenarioId}::${scenario.version}`, scenario);
    },
    listAuthoredScenarios: () => [...stored.values()],
    getAuthoredScenario: (scenarioId) =>
      [...stored.values()].filter((s) => s.scenarioId === scenarioId).sort((a, b) => b.version - a.version)[0],
    saveScenarioReviewDecision: (record) => {
      decisions.push(record);
    },
    listScenarioReviewDecisions: () => [...decisions],
  };
}

function compose(persistence: ApiPersistenceSink) {
  return ApiApplication.create()
    .withContext(undefined, persistence, { auth: { allowDevDefaultIdentity: false } })
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerAuthoringRoutes(app, ctx);
      registerAdminGraphqlRoutes(app, ctx);
    })
    .build().app;
}

function facultyHeaders() {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signAuthToken({
      identity: { subject: "faculty_ch1", role: "faculty" },
      secret: DEFAULT_DEV_AUTH_SECRET,
    })}`,
  };
}

describe("CH1 approval blocks", () => {
  it("proposal create warns, proposal approval blocks until the child rules pass", async () => {
    const persistence = memoryAuthored();
    const app = compose(persistence);
    const headers = facultyHeaders();

    const created = await app.request(PROPOSALS_PATH, {
      method: "POST",
      headers,
      body: JSON.stringify({
        proposalId: "proposal_ch1_child",
        scenario: structuredClone(pediatricAsthmaScenario),
        generatedFields: [
          {
            path: "title",
            value: "Model drafted pediatric asthma title",
            provenance: { source: "model", providerId: "mock-model", generatedAt: NOW },
            uncertainty: { score: 0.2, rationale: "Free-text generation." },
          },
        ],
      }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      proposal: { proposalId: string; revisionDigest: string };
      childSafetyWarnings: string[];
    };
    expect(createdBody.childSafetyWarnings.join(" ")).toContain("[CH1.R3]");

    const approved = await app.request(`${PROPOSALS_PATH}/proposal_ch1_child/approve`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        reviewerId: "faculty_ch1",
        comments: "Looks fine.",
        evidenceRefs: ["evidence:ch1"],
        acceptedFieldPaths: ["title"],
        revisionDigest: createdBody.proposal.revisionDigest,
      }),
    });
    expect(approved.status).toBe(409);
    const approvedBody = (await approved.json()) as { error: string; problems: string[] };
    expect(approvedBody.error).toBe("child_safety_blocked");
    expect(approvedBody.problems.join(" ")).toContain("[CH1.R3]");
    expect(persistence.stored.size).toBe(0);
  });

  it("faculty GraphQL approval of the child case is refused; changes-requested is not", async () => {
    const persistence = memoryAuthored();
    const app = compose(persistence);
    const headers = facultyHeaders();
    const scenario = structuredClone(pediatricAsthmaScenario);
    persistence.saveAuthoredScenario?.(scenario);
    const identity = authoredScenarioContentIdentity(scenario);

    const mutation = `
      mutation SubmitScenarioReview($input: ScenarioReviewDecisionInput!) {
        submitScenarioReview(input: $input) { scenarioId version status review { clinical } }
      }
    `;
    const submit = async (decision: string) =>
      app.request(routeById("admin-graphql-execute").path, {
        method: "POST",
        headers,
        body: JSON.stringify({
          query: mutation,
          operationName: "SubmitScenarioReview",
          variables: {
            input: {
              scenarioId: scenario.scenarioId,
              version: scenario.version,
              reviewerId: "faculty_ch1",
              reviewerRole: "clinical",
              decision,
              comments: "CH1 approval test.",
              evidenceRefs: [`authoredContentIdentity:${identity}`],
            },
          },
        }),
      });

    // Changes-requested is a reviewer asking for fixes, not an approval: allowed.
    const changes = await submit("CHANGES_REQUESTED");
    expect(changes.status).toBe(200);
    const changesBody = (await changes.json()) as { errors?: Array<{ message: string }> };
    expect(changesBody.errors).toBeUndefined();

    const approved = await submit("APPROVED");
    const approvedBody = (await approved.json()) as { errors?: Array<{ message: string }> };
    expect(approvedBody.errors?.map((error) => error.message).join(" ")).toContain("Scenario approval refused");
    expect(approvedBody.errors?.map((error) => error.message).join(" ")).toContain("[CH1.R3]");
    // No approval decision was recorded for the blocked submit.
    expect(persistence.decisions.filter((record) => record.decision === "approved")).toEqual([]);
  });
});
