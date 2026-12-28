/**
 * RV1: a reviewer states their specialty when signing, and a child case's
 * clinical step counts only when that statement is "pediatrician".
 * The passing child case is the shipped pediatric asthma case with its
 * CH1.R3/R7/R8 problems fixed in the clone (the shipped case is unedited).
 * Each refusal here fails without the server rule: the page is never the
 * only gate, submitScenarioReview refuses in the resolver.
 */
import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { signAuthToken } from "../test/test-auth-token.js";
import { pediatricAsthmaScenario } from "@openclinxr/scenario-fixtures/pediatric-asthma";
import type { Scenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import { ApiApplication } from "./api-application.js";
import type { ApiPersistenceSink, ApiScenarioReviewDecisionRecord } from "./api-types.js";
import { buildExamAssemblyScenarioPool } from "./exam-assembly-pool.js";
import { routeById } from "./route-catalog.js";
import { registerAdminGraphqlRoutes } from "./routes/admin-graphql-routes.js";
import { registerAuthoringRoutes } from "./routes/authoring-routes.js";
import { authoredScenarioContentIdentity } from "./scenario-review-promotion.js";

const GRAPHQL_PATH = routeById("admin-graphql-execute").path;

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
      identity: { subject: "faculty_rv1", role: "faculty" },
      secret: DEFAULT_DEV_AUTH_SECRET,
    })}`,
  };
}

type MutableRecord = Record<string, unknown>;

function patientOf(scenario: Scenario): MutableRecord {
  const patient = scenario.actors.find((actor) => actor.role === "patient");
  if (!patient) throw new Error("fixture needs a patient");
  return patient as unknown as MutableRecord;
}

function phenotypeOf(scenario: Scenario): MutableRecord {
  return patientOf(scenario)["phenotype"] as MutableRecord;
}

/** The shipped pediatric case with CH1.R3/R7/R8 fixed, so only RV1 can block. */
function passingChildScenario(): Scenario {
  const scenario = structuredClone(pediatricAsthmaScenario);
  const phenotype = phenotypeOf(scenario);
  phenotype["weight_kg"] = 26;
  phenotype["garmentLayers"] = ["short_sleeve_exam_tshirt", "elvs_jeans_straight_leg"];
  scenario.clinicalObjectives = [
    ...scenario.clinicalObjectives,
    "Explain the exam to the child in simple words before each step",
    "Ask the child for their agreement before the exam steps",
  ];
  return scenario;
}

/** An otherwise adult-worded case whose patient age is written but unusable. */
function unusableAgeScenario(age: unknown): Scenario {
  const scenario = passingChildScenario();
  scenario.title = "Breathing case";
  scenario.environment = {
    environmentId: "urgent_care_bay_v1",
    name: "Urgent Care Bay",
    description: "Urgent care bay.",
  };
  const patient = patientOf(scenario);
  patient["displayName"] = "Pat";
  patient["demeanor"] = "short sentences";
  const profile = patient["communicationProfile"] as MutableRecord;
  profile["culturalLanguageNotes"] = ["plain English"];
  const phenotype = phenotypeOf(scenario);
  phenotype["age"] = age;
  phenotype["body_profile"] = "adult_standard";
  phenotype["gender_presentation"] = "adult_female";
  phenotype["wardrobeRole"] = "patient_casual_adult";
  phenotype["clothing_style"] = "adult_tshirt";
  phenotype["skin_tone"] = "warm_light";
  phenotype["role_visual_cue"] = "patient";
  phenotype["fitProfile"] = "adult_fit";
  return scenario;
}

const SUBMIT_MUTATION = `
  mutation SubmitScenarioReview($input: ScenarioReviewDecisionInput!) {
    submitScenarioReview(input: $input) {
      scenarioId version status authoredContentIdentity
      review { clinical psychometric legal simulationQa }
    }
  }
`;

const DETAIL_QUERY = `
  query ScenarioDetail($scenarioId: ID!, $version: Int!) {
    scenario(scenarioId: $scenarioId, version: $version) {
      scenarioId version status authoredContentIdentity
      review { clinical psychometric legal simulationQa }
    }
  }
`;

const HISTORY_QUERY = `
  query ScenarioReviewDecisions($scenarioId: ID!, $version: Int!) {
    scenarioReviewDecisions(scenarioId: $scenarioId, version: $version) {
      reviewerRole reviewerSpecialty decision reviewedAt
    }
  }
`;

type GraphqlBody<T> = { data?: T; errors?: Array<{ message: string }> };

async function graphql<T>(
  app: ReturnType<typeof compose>,
  operationName: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<GraphqlBody<T>> {
  const response = await app.request(GRAPHQL_PATH, {
    method: "POST",
    headers: facultyHeaders(),
    body: JSON.stringify({ query, operationName, variables }),
  });
  return (await response.json()) as GraphqlBody<T>;
}

type SubmitData = {
  submitScenarioReview?: {
    scenarioId?: string;
    version?: number;
    status?: string;
    authoredContentIdentity?: string | null;
    review?: { clinical?: string; psychometric?: string; legal?: string; simulationQa?: string };
  };
};

function submitReview(
  app: ReturnType<typeof compose>,
  scenario: Scenario,
  input: {
    reviewerRole: string;
    decision: string;
    reviewerSpecialty?: string;
    identity?: string | undefined;
  },
) {
  const identity = input.identity ?? authoredScenarioContentIdentity(scenario);
  return graphql<SubmitData>(app, "SubmitScenarioReview", SUBMIT_MUTATION, {
    input: {
      scenarioId: scenario.scenarioId,
      version: scenario.version,
      reviewerId: "faculty_rv1",
      reviewerRole: input.reviewerRole,
      ...(input.reviewerSpecialty === undefined ? {} : { reviewerSpecialty: input.reviewerSpecialty }),
      decision: input.decision,
      comments: "RV1 approval test.",
      evidenceRefs: [`authoredContentIdentity:${identity}`],
    },
  });
}

function errorText(body: GraphqlBody<unknown>): string {
  return (body.errors ?? []).map((error) => error.message).join(" ");
}

describe("RV1 pediatrician clinical sign-off", () => {
  it("refuses a child clinical sign-off with no specialty and with another specialty, accepts pediatrician", async () => {
    const persistence = memoryAuthored();
    const app = compose(persistence);
    const scenario = passingChildScenario();
    persistence.saveAuthoredScenario?.(scenario);

    const noSpecialty = await submitReview(app, scenario, { reviewerRole: "clinical", decision: "APPROVED" });
    expect(errorText(noSpecialty)).toContain("pediatrician");
    expect(errorText(noSpecialty)).toContain("No specialty is stated");

    const clinician = await submitReview(app, scenario, {
      reviewerRole: "clinical",
      decision: "APPROVED",
      reviewerSpecialty: "clinician",
    });
    expect(errorText(clinician)).toContain("The recorded specialty is clinician, not pediatrician");

    // Neither refusal recorded a decision.
    expect(persistence.decisions).toEqual([]);

    const pediatrician = await submitReview(app, scenario, {
      reviewerRole: "clinical",
      decision: "APPROVED",
      reviewerSpecialty: "pediatrician",
    });
    expect(errorText(pediatrician)).toBe("");
    expect(pediatrician.data?.submitScenarioReview?.review?.clinical).toBe("approved");
    // The in-memory store keeps the stated specialty.
    expect(persistence.decisions).toHaveLength(1);
    expect(persistence.decisions[0]?.reviewerSpecialty).toBe("pediatrician");
  });

  it("age 17 needs the statement and age 18 does not (adult unchanged, specialty still recorded)", async () => {
    const persistence = memoryAuthored();
    const app = compose(persistence);

    const seventeen = passingChildScenario();
    phenotypeOf(seventeen)["age"] = 17;
    persistence.saveAuthoredScenario?.(seventeen);
    const refused17 = await submitReview(app, seventeen, {
      reviewerRole: "clinical",
      decision: "APPROVED",
      reviewerSpecialty: "clinician",
    });
    expect(errorText(refused17)).toContain("not pediatrician");
    const signing = memoryAuthored();
    signing.saveAuthoredScenario?.(seventeen);
    const accepted17 = await submitReview(compose(signing), seventeen, {
      reviewerRole: "clinical",
      decision: "APPROVED",
      reviewerSpecialty: "pediatrician",
    });
    expect(errorText(accepted17)).toBe("");

    const eighteen = passingChildScenario();
    phenotypeOf(eighteen)["age"] = 18;
    persistence.saveAuthoredScenario?.(eighteen);
    const accepted18 = await submitReview(app, eighteen, {
      reviewerRole: "clinical",
      decision: "APPROVED",
      reviewerSpecialty: "clinician",
    });
    expect(errorText(accepted18)).toBe("");
    expect(accepted18.data?.submitScenarioReview?.review?.clinical).toBe("approved");
    expect(persistence.decisions.at(-1)?.reviewerSpecialty).toBe("clinician");

    // Adult with no specialty at all keeps today's behaviour.
    const adultNoSpecialty = await submitReview(app, eighteen, {
      reviewerRole: "clinical",
      decision: "APPROVED",
    });
    expect(errorText(adultNoSpecialty)).toBe("");
  });

  it("a stated text or null age is not read as adult: pediatrician required, then accepted", async () => {
    const persistence = memoryAuthored();
    const app = compose(persistence);

    for (const age of ["eight", null]) {
      const scenario = unusableAgeScenario(age);
      persistence.saveAuthoredScenario?.(scenario);
      const refused = await submitReview(app, scenario, { reviewerRole: "clinical", decision: "APPROVED" });
      expect(errorText(refused)).toContain("an age that cannot be read");
      expect(errorText(refused)).toContain("pediatrician");

      const accepted = await submitReview(app, scenario, {
        reviewerRole: "clinical",
        decision: "APPROVED",
        reviewerSpecialty: "pediatrician",
      });
      expect(errorText(accepted)).toBe("");
    }
  });

  it("only the clinical step is gated: legal approval and changes-requested need no pediatrician", async () => {
    const persistence = memoryAuthored();
    const app = compose(persistence);
    const scenario = passingChildScenario();
    persistence.saveAuthoredScenario?.(scenario);

    const legal = await submitReview(app, scenario, {
      reviewerRole: "legal",
      decision: "APPROVED",
      reviewerSpecialty: "legal",
    });
    expect(errorText(legal)).toBe("");

    const changes = await submitReview(app, scenario, { reviewerRole: "clinical", decision: "CHANGES_REQUESTED" });
    expect(errorText(changes)).toBe("");
  });

  it("refuses a specialty outside the fixed list", async () => {
    const persistence = memoryAuthored();
    const app = compose(persistence);
    const scenario = passingChildScenario();
    phenotypeOf(scenario)["age"] = 40;
    persistence.saveAuthoredScenario?.(scenario);

    const refused = await submitReview(app, scenario, {
      reviewerRole: "clinical",
      decision: "APPROVED",
      reviewerSpecialty: "surgeon",
    });
    expect(errorText(refused)).toContain("must be one of: pediatrician, clinician, psychometrician, legal, simulation_qa");
    expect(persistence.decisions).toEqual([]);
  });

  it("an older child approval without the statement lists as not approved, is not in the pool, and history shows no specialty", async () => {
    const persistence = memoryAuthored();
    const app = compose(persistence);
    const scenario = passingChildScenario();
    // Pre-RV1 promotion: stored document approved, four decisions recorded
    // with no specialty statement. The legacy decisions bind to the stored
    // document's identity, as the submit path issued them pre-RV1.
    const approvedDoc: Scenario = {
      ...scenario,
      status: "approved",
      review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
      governance: { ...scenario.governance, validationStage: "stage_1_expert_reviewed" },
    };
    const identity = authoredScenarioContentIdentity(approvedDoc);
    persistence.saveAuthoredScenario?.(approvedDoc);
    for (const reviewerRole of ["clinical", "psychometric", "legal", "simulationQa"] as const) {
      persistence.decisions.push({
        scenarioId: scenario.scenarioId,
        version: scenario.version,
        reviewerRole,
        reviewerId: "legacy_reviewer",
        decision: "approved",
        comments: "Recorded before RV1.",
        evidenceRefs: [`authoredContentIdentity:${identity}`],
        reviewedAt: "2026-12-01T09:00:00.000Z",
      });
    }

    const detail = await graphql<{ scenario?: { status?: string; review?: { clinical?: string } } }>(
      app,
      "ScenarioDetail",
      DETAIL_QUERY,
      { scenarioId: scenario.scenarioId, version: scenario.version },
    );
    expect(detail.data?.scenario?.status).not.toBe("APPROVED");
    expect(detail.data?.scenario?.review?.clinical).not.toBe("approved");

    const pool = await buildExamAssemblyScenarioPool(persistence);
    const pooled = pool.find((candidate) => candidate.scenarioId === scenario.scenarioId);
    expect(pooled?.status).not.toBe("approved");

    const history = await graphql<{
      scenarioReviewDecisions?: Array<{ reviewerRole: string; reviewerSpecialty: string | null }>;
    }>(app, "ScenarioReviewDecisions", HISTORY_QUERY, {
      scenarioId: scenario.scenarioId,
      version: scenario.version,
    });
    expect(history.errors).toBeUndefined();
    expect(history.data?.scenarioReviewDecisions?.length).toBe(4);
    expect(history.data?.scenarioReviewDecisions?.every((record) => record.reviewerSpecialty === null)).toBe(true);

    // Signing again with pediatrician makes it count and playable.
    const resigned = await submitReview(app, approvedDoc, {
      reviewerRole: "clinical",
      decision: "APPROVED",
      reviewerSpecialty: "pediatrician",
    });
    expect(errorText(resigned)).toBe("");
    expect(resigned.data?.submitScenarioReview?.status).toBe("APPROVED");

    const poolAfter = await buildExamAssemblyScenarioPool(persistence);
    const pooledAfter = poolAfter.find((candidate) => candidate.scenarioId === scenario.scenarioId);
    expect(pooledAfter?.status).toBe("approved");
  });

  it("editing the case after sign-off clears the clinical sign-off exactly as identity staleness does today", async () => {
    const persistence = memoryAuthored();
    const app = compose(persistence);
    const scenario = passingChildScenario();
    persistence.saveAuthoredScenario?.(scenario);

    const signed = await submitReview(app, scenario, {
      reviewerRole: "clinical",
      decision: "APPROVED",
      reviewerSpecialty: "pediatrician",
    });
    expect(errorText(signed)).toBe("");

    const edited: Scenario = { ...structuredClone(scenario), title: "Pediatric Asthma With Parent Anxiety (edited)" };
    const saved = await app.request(routeById("save-authored-scenario").path, {
      method: "POST",
      headers: facultyHeaders(),
      body: JSON.stringify({ scenario: edited }),
    });
    expect(saved.status).toBe(201);

    const detail = await graphql<{ scenario?: { authoredContentIdentity?: string | null } }>(
      app,
      "ScenarioDetail",
      DETAIL_QUERY,
      { scenarioId: scenario.scenarioId, version: scenario.version },
    );
    const newIdentity = detail.data?.scenario?.authoredContentIdentity;
    expect(newIdentity).toBeTruthy();
    expect(newIdentity).not.toBe(authoredScenarioContentIdentity(scenario));

    // A fresh legal decision on the edited case promotes from current
    // identity only: the pre-edit clinical sign-off no longer counts.
    const legal = await submitReview(app, edited, {
      reviewerRole: "legal",
      decision: "APPROVED",
      reviewerSpecialty: "legal",
      identity: newIdentity ?? undefined,
    });
    expect(errorText(legal)).toBe("");
    expect(legal.data?.submitScenarioReview?.review?.clinical).not.toBe("approved");
    const stored = persistence.stored.get(`${scenario.scenarioId}::${scenario.version}`);
    expect(stored?.review?.clinical).not.toBe("approved");
    expect(stored?.status).not.toBe("approved");
  });
});
