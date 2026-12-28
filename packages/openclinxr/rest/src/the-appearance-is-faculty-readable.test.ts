/**
 * U9: the author's description of how the patient looks is faculty-readable
 * in `facultyScenarioCase.appearance` (exact version, faculty gate), the
 * random-once seed/note values never ride along, and a case with no
 * phenotype reads appearance null.
 */

import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { signAuthToken } from "../test/test-auth-token.js";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import type { Scenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import {
  ApiApplication,
  type ApiPersistenceSink,
  registerAdminGraphqlRoutes,
  registerAuthoringRoutes,
} from "@openclinxr/rest";
import { routeById } from "@openclinxr/rest/route-catalog";

const GRAPHQL_PATH = routeById("admin-graphql-execute").path;
const CASE_ID = "appearance_case_v1";

const FACULTY_QUERY = `
  query FacultyScenarioCase($scenarioId: ID!, $version: Int!) {
    facultyScenarioCase(scenarioId: $scenarioId, version: $version) {
      actors {
        actorId
        role
        appearance {
          genderPresentation bodyProfile build skinTone hairColor hairStyle
          heightCm clothingStyle garmentLayers skinToneChosenAtRandom
        }
      }
    }
  }
`;

function caseWithAppearance(): Scenario {
  return {
    ...edChestPainScenario,
    scenarioId: CASE_ID,
    version: 1,
    status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    actors: edChestPainScenario.actors.map((actor) =>
      actor.role === "patient"
        ? {
            ...actor,
            phenotype: {
              age: 54,
              gender_presentation: "adult_female",
              body_profile: "adult_standard",
              build: "average_adult",
              skin_tone: "deep_warm",
              skin_tone_selection_seed: "CANARY-U9-SEED-99",
              skin_tone_selection_note: "chosen at random",
              hair_color: "black",
              hair_style: "toigo_blunt_bob",
              height_cm: 170,
              clothing_style: "clinical_exam_tshirt_chest_pain",
              garmentLayers: ["hospital_gown"],
            } as unknown as NonNullable<Scenario["actors"][number]["phenotype"]>,
          }
        : actor,
    ),
  };
}

function compose(persistence: ApiPersistenceSink) {
  return ApiApplication.create()
    .withContext(undefined, persistence, { auth: { allowDevDefaultIdentity: true } })
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerAuthoringRoutes(app, ctx);
      registerAdminGraphqlRoutes(app, ctx);
    })
    .build().app;
}

function memorySink(): ApiPersistenceSink {
  const stored = new Map<string, Scenario>();
  return {
    saveAuthoredScenario: (scenario) => {
      stored.set(`${scenario.scenarioId}::${scenario.version}`, scenario);
    },
    listAuthoredScenarios: () => [...stored.values()],
    getAuthoredScenario: (scenarioId) =>
      [...stored.values()].filter((s) => s.scenarioId === scenarioId).sort((a, b) => b.version - a.version)[0],
    saveScenarioReviewDecision: () => undefined,
    listScenarioReviewDecisions: () => [],
  };
}

type Appearance = {
  genderPresentation?: string | null;
  bodyProfile?: string | null;
  build?: string | null;
  skinTone?: string | null;
  hairColor?: string | null;
  hairStyle?: string | null;
  heightCm?: number | null;
  clothingStyle?: string | null;
  garmentLayers?: string[];
  skinToneChosenAtRandom?: boolean;
};
type FacultyData = { facultyScenarioCase?: { actors?: Array<{ role: string; appearance?: Appearance | null }> } | null };

async function facultyActors(app: ReturnType<typeof compose>) {
  const response = await app.request(GRAPHQL_PATH, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${signAuthToken({
        identity: { subject: "faculty_reviewer_001", role: "faculty" },
        secret: DEFAULT_DEV_AUTH_SECRET,
      })}`,
    },
    body: JSON.stringify({
      query: FACULTY_QUERY,
      operationName: "FacultyScenarioCase",
      variables: { scenarioId: CASE_ID, version: 1 },
    }),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { data?: FacultyData; errors?: Array<{ message: string }> };
  expect(body.errors).toBeUndefined();
  return body.data?.facultyScenarioCase?.actors ?? [];
}

describe("the patient appearance in faculty review (U9)", () => {
  it("faculty read the appearance fields; seed and note values never ride along", async () => {
    const app = compose(memorySink());
    const save = await app.request(routeById("save-authored-scenario").path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: caseWithAppearance() }),
    });
    expect(save.status).toBe(201);

    const actors = await facultyActors(app);
    const patient = actors.find((actor) => actor.role === "patient");
    expect(patient?.appearance).toEqual({
      genderPresentation: "adult_female",
      bodyProfile: "adult_standard",
      build: "average_adult",
      skinTone: "deep_warm",
      hairColor: "black",
      hairStyle: "toigo_blunt_bob",
      heightCm: 170,
      clothingStyle: "clinical_exam_tshirt_chest_pain",
      garmentLayers: ["hospital_gown"],
      skinToneChosenAtRandom: true,
    });
    expect(JSON.stringify(actors)).not.toContain("CANARY-U9-SEED-99");
    expect(JSON.stringify(actors)).not.toContain("chosen at random");
  });

  it("an actor with no phenotype reads appearance null", async () => {
    const app = compose(memorySink());
    const scenario: Scenario = {
      ...caseWithAppearance(),
      actors: caseWithAppearance().actors.map((actor) => {
        if (actor.role !== "patient") {
          return actor;
        }
        const { phenotype: _phenotype, ...rest } = actor;
        return rest;
      }),
    };
    const save = await app.request(routeById("save-authored-scenario").path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario }),
    });
    expect(save.status).toBe(201);

    const actors = await facultyActors(app);
    expect(actors.find((actor) => actor.role === "patient")?.appearance).toBeNull();
  });
});
