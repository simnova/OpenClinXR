/**
 * Diagnosis: the admin GraphQL schema declared mutation assembleExamForm and
 * query examForm, but createAdminGraphqlRoot implemented neither — executing
 * the shipped AssembleExamForm document failed on the non-nullable ExamForm
 * field and examForm always answered null, while REST POST /exam-forms was
 * the only working assembly entry (golden-path seam map 2026-12-30 §2, §7
 * row "Pool -> exam form").
 *
 * Known-good: REST POST /exam-forms assembly semantics (#108) pass their own
 * tests (approved-only stations, fail-soft short form).
 *
 * Counterweight: the GraphQL entry must not drift from the REST assembly for
 * the same pool, and it must keep the REST bearer posture — control-plane,
 * any authenticated caller (learner included), not the faculty-only gate the
 * review-workflow mutations use.
 *
 * ## FIXED
 * createAdminGraphqlRoot resolves assembleExamForm through
 * assembleExamFormFromAssemblyPool — the same pool -> blueprint -> station
 * selection -> approved-only filter -> assemble -> saveExamForm path POST
 * /exam-forms runs — and resolves examForm through the same persistence sink
 * (loadExamForm).
 *
 * NOT TESTED: a production identity provider; a deployed Mongo service.
 */

import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import type { ExamForm } from "@openclinxr/exam-assembly";
import { adminGraphqlDocumentByOperationName } from "@openclinxr/graphql/documents";
import { createDefaultScenarioRuntime } from "@openclinxr/scenario-runtime";
import { describe, expect, it } from "vitest";
import { signAuthToken } from "../test/test-auth-token.js";
import {
  ApiApplication,
  type ApiPersistenceSink,
  registerAdminGraphqlRoutes,
  registerExamRoutes,
} from "@openclinxr/rest";
import { routeById } from "@openclinxr/rest/route-catalog";

const GRAPHQL_PATH = routeById("admin-graphql-execute").path;
const REST_FORM_PATH = routeById("create-exam-form").path;
const ASSEMBLE_DOCUMENT = adminGraphqlDocumentByOperationName("AssembleExamForm").source;
const FORM_ID = "form_graphql_assembly_001";
const DEFAULT_FORM_ID = "form_openclinxr_pilot_001";

const EXAM_FORM_READ_DOCUMENT = `
  query ExamFormRead($examFormId: ID!) {
    examForm(examFormId: $examFormId) {
      examFormId
      blueprintId
      status
      stationRefs {
        order
        scenarioId
        scenarioVersion
        title
      }
    }
  }
`;

function durableSink(): { persistence: ApiPersistenceSink; forms: Map<string, ExamForm> } {
  const forms = new Map<string, ExamForm>();
  return {
    forms,
    persistence: {
      saveExamForm: (form) => {
        forms.set(form.examFormId, form);
      },
      loadExamForm: (examFormId) => forms.get(examFormId),
    },
  };
}

function compose(persistence: ApiPersistenceSink) {
  return ApiApplication.create()
    .withContext(createDefaultScenarioRuntime(), persistence, { auth: { allowDevDefaultIdentity: true } })
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerAdminGraphqlRoutes(app, ctx);
      registerExamRoutes(app, ctx);
    })
    .build().app;
}

function authHeaders(role: "learner" | "faculty"): Record<string, string> {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signAuthToken({
      identity:
        role === "learner"
          ? { subject: "learner_001", role: "learner", learnerId: "learner_001" }
          : { subject: "faculty_001", role: "faculty" },
      secret: DEFAULT_DEV_AUTH_SECRET,
    })}`,
  };
}

async function graphql(
  app: ReturnType<typeof compose>,
  input: {
    operationName: string;
    query: string;
    variables: Record<string, unknown>;
    headers?: Record<string, string>;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await app.request(GRAPHQL_PATH, {
    method: "POST",
    headers: input.headers ?? authHeaders("faculty"),
    body: JSON.stringify({
      query: input.query,
      operationName: input.operationName,
      variables: input.variables,
    }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function graphqlData(body: Record<string, unknown>, field: string): Record<string, unknown> | null {
  expect(body).not.toHaveProperty("errors");
  const data = body["data"] as Record<string, unknown>;
  return data[field] as Record<string, unknown> | null;
}

describe("the admin GraphQL root assembles exam forms on the REST assembly path", () => {
  it("assembles the same form REST assembles for the same pool, then reads it back by id", async () => {
    const sink = durableSink();
    const app = compose(sink.persistence);

    const rest = await app.request(REST_FORM_PATH, {
      method: "POST",
      headers: authHeaders("faculty"),
      body: JSON.stringify({ examFormId: FORM_ID, stationCount: 2 }),
    });
    expect(rest.status).toBe(201);
    const restForm = (await rest.json()) as ExamForm;
    // Empty persistence: the pool is the fixture bank, whose only approved
    // member is the ED chest-pain case, so the approved-only filter leaves
    // the fail-soft short form (#108): one station against two slots.
    expect(restForm.stationRefs).toHaveLength(1);
    expect(restForm.stationRefs[0]?.scenarioId).toBe("ed_chest_pain_priority_v1");
    const restSaved = structuredClone(sink.forms.get(FORM_ID));
    expect(restSaved).toEqual(restForm);

    const assembled = await graphql(app, {
      operationName: "AssembleExamForm",
      query: ASSEMBLE_DOCUMENT,
      variables: { input: { examFormId: FORM_ID, stationCount: 2 } },
    });
    expect(assembled.status).toBe(200);
    const form = graphqlData(assembled.body, "assembleExamForm") as Record<string, unknown>;
    // The mutation carries the same projection the REST response carries for
    // these fields, and saves the identical form on the durable store.
    expect(form).toEqual({
      examFormId: restForm.examFormId,
      blueprintId: restForm.blueprintId,
      status: restForm.status,
      stationRefs: restForm.stationRefs,
    });
    expect(sink.forms.get(FORM_ID)).toEqual(restSaved);

    const read = await graphql(app, {
      operationName: "ExamFormRead",
      query: EXAM_FORM_READ_DOCUMENT,
      variables: { examFormId: FORM_ID },
    });
    expect(read.status).toBe(200);
    expect(graphqlData(read.body, "examForm")).toEqual(form);

    const missing = await graphql(app, {
      operationName: "ExamFormRead",
      query: EXAM_FORM_READ_DOCUMENT,
      variables: { examFormId: "form_graphql_assembly_missing" },
    });
    expect(missing.status).toBe(200);
    expect(graphqlData(missing.body, "examForm")).toBeNull();
  });

  it("keeps the REST control-plane bearer posture instead of the faculty-only gate", async () => {
    const sink = durableSink();
    const app = compose(sink.persistence);

    // REST POST /exam-forms answers an authenticated learner (control-plane
    // route); the mutation runs that same path, so it keeps the same posture
    // rather than the faculty-only gate saveFacultyScoreDraft and friends use.
    const learner = await graphql(app, {
      operationName: "AssembleExamForm",
      query: ASSEMBLE_DOCUMENT,
      variables: { input: { examFormId: FORM_ID, stationCount: 2 } },
      headers: authHeaders("learner"),
    });
    expect(learner.status).toBe(200);
    expect(graphqlData(learner.body, "assembleExamForm")).toMatchObject({ examFormId: FORM_ID });
    expect(sink.forms.get(FORM_ID)?.examFormId).toBe(FORM_ID);
  });

  it("applies the same server defaults as REST when the input omits them", async () => {
    const sink = durableSink();
    const app = compose(sink.persistence);

    const rest = await app.request(REST_FORM_PATH, {
      method: "POST",
      headers: authHeaders("faculty"),
      body: JSON.stringify({}),
    });
    expect(rest.status).toBe(201);
    const restForm = (await rest.json()) as ExamForm;
    expect(restForm.examFormId).toBe(DEFAULT_FORM_ID);

    const assembled = await graphql(app, {
      operationName: "AssembleExamForm",
      query: ASSEMBLE_DOCUMENT,
      variables: { input: {} },
    });
    expect(assembled.status).toBe(200);
    expect(graphqlData(assembled.body, "assembleExamForm")).toMatchObject({ examFormId: DEFAULT_FORM_ID });
    expect(sink.forms.get(DEFAULT_FORM_ID)).toEqual(restForm);
  });
});
