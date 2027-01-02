import { canReadStationRun, hasFacultyAccess } from "@openclinxr/auth";
import { createGraphqlCodegenPlan, executeAdminGraphql, openClinXrAdminSchemaSdl } from "@openclinxr/graphql";
import { adminGraphqlDocuments } from "@openclinxr/graphql/documents";
import { routeById } from "@openclinxr/rest/route-catalog";
import type { Hono } from "hono";
import { readJsonBody } from "../json-body.js";
import type { ApiAppContext } from "../api-app-context.js";
import { createAdminGraphqlRoot, isFacultyOnlyGraphqlOperation } from "../api-route-support.js";
import { recordGraphqlOperationSpan } from "@rest-lib/telemetry-spans";
import { isRecord, stripLearnerBranchScheduling } from "../api-support.js";
import type { ApiAppVariables } from "../api-types.js";

/** AdminGraphql domain routes (composition-root migration). */
export function registerAdminGraphqlRoutes(app: Hono<{ Variables: ApiAppVariables }>, ctx: ApiAppContext): void {
  const { runtime, persistence, telemetry, adminScenarioOverrides, sessionOwners } = ctx;

  app.get(routeById("admin-graphql-schema").path, () =>
    new Response(openClinXrAdminSchemaSdl, {
      headers: { "content-type": "text/plain; charset=utf-8" },
    }),
  );

  app.get(routeById("admin-graphql-codegen-plan").path, (context) => context.json(createGraphqlCodegenPlan()));

  app.get(routeById("admin-graphql-documents").path, (context) => context.json(adminGraphqlDocuments));

  app.post(routeById("admin-graphql-execute").path, async (context) => {
    const body = (await readJsonBody(context)) as {
      query?: unknown;
      variables?: unknown;
      operationName?: unknown;
    };
    const graphqlOperationName = typeof body.operationName === "string" && body.operationName.length > 0 ? body.operationName : "anonymous";
    const graphqlStarted = performance.now();

    if (typeof body.query !== "string" || body.query.length === 0) {
      await recordGraphqlOperationSpan(telemetry, {
        operationName: graphqlOperationName,
        statusCode: 400,
        durationMs: Number((performance.now() - graphqlStarted).toFixed(2)),
        hasErrors: true,
      });
      return context.json({ errors: [{ message: "query_required" }] }, 400);
    }

    if (isFacultyOnlyGraphqlOperation(graphqlOperationName, body.query) && !hasFacultyAccess(context.get("identity"))) {
      await recordGraphqlOperationSpan(telemetry, {
        operationName: graphqlOperationName,
        statusCode: 403,
        durationMs: Number((performance.now() - graphqlStarted).toFixed(2)),
        hasErrors: true,
      });
      return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
    }

    const identity = context.get("identity");
    const result = await executeAdminGraphql(
      {
        query: body.query,
        ...(isRecord(body.variables) ? { variables: body.variables } : {}),
        ...(graphqlOperationName !== "anonymous" ? { operationName: graphqlOperationName } : {}),
      },
      {
        ...(hasFacultyAccess(identity) ? {
          examForm: ({ examFormId }: { examFormId: string }) => persistence.getExamForm?.(examFormId),
        } : {}),
        ...createAdminGraphqlRoot(runtime, persistence, adminScenarioOverrides, {
          ...(ctx.state.runtimeRealismEvidenceInputReviewDecisionRecord ? { runtimeRealismEvidenceInputReviewDecisionRecord: ctx.state.runtimeRealismEvidenceInputReviewDecisionRecord } : {}),
          ...(ctx.state.runtimeVisualEvidenceAttachmentRecord ? { runtimeVisualEvidenceAttachmentRecord: ctx.state.runtimeVisualEvidenceAttachmentRecord } : {}),
          canReadRun: (stationRunId) => {
            const owner = sessionOwners.get(stationRunId);
            return owner === undefined ? hasFacultyAccess(identity) : canReadStationRun(identity, owner);
          },
        }),
      },
    );
    await recordGraphqlOperationSpan(telemetry, {
      operationName: graphqlOperationName,
      statusCode: 200,
      durationMs: Number((performance.now() - graphqlStarted).toFixed(2)),
      hasErrors: Boolean(result.errors?.length),
    });

    return context.json(stripLearnerBranchScheduling(result, identity));
  });

}
