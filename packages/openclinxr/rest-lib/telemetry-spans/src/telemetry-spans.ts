/**
 * Telemetry span recording for REST routes: API route spans (with route-catalog
 * matching) and GraphQL operation spans, each warning once instead of failing
 * the request when the recorder rejects. Split from api-support.ts and
 * api-route-support.ts.
 */
import { openClinXrSpanNames, type TelemetryRecorder, type TelemetrySpanRecord, telemetryRouteAttributes } from "@openclinxr/telemetry";
import { matchOpenClinXrRestRoute } from "@rest-lib/route-lookup";

export async function recordApiRouteSpan(
  telemetry: TelemetryRecorder,
  input: {
    method: string;
    url: string;
    statusCode: number;
    durationMs: number;
    errorType?: string;
  },
): Promise<void> {
  const routeMatch = matchOpenClinXrRestRoute(input.method, new URL(input.url).pathname);
  const span: TelemetrySpanRecord = {
    name: openClinXrSpanNames.apiRoute,
    attributes: telemetryRouteAttributes({
      routeId: routeMatch?.route.id ?? "unmatched",
      ...(routeMatch ? {
        routeSurface: routeMatch.route.surface,
        stationRunScoped: routeMatch.route.stationRunScoped,
      } : {}),
    }),
    durationMs: input.durationMs,
    statusCode: input.statusCode,
    ...(input.errorType ? { errorType: input.errorType } : {}),
  };

  await Promise.resolve(telemetry.recordSpan(span)).catch((error: unknown) => {
    console.warn(
      "[openclinxr:rest] API route telemetry failed:",
      error instanceof Error ? error.message : String(error),
    );
  });

}

export async function recordGraphqlOperationSpan(
  telemetry: TelemetryRecorder,
  input: {
    operationName: string;
    statusCode: number;
    durationMs: number;
    hasErrors: boolean;
  },
): Promise<void> {
  await Promise.resolve(telemetry.recordSpan({
    name: openClinXrSpanNames.graphqlOperation,
    attributes: telemetryRouteAttributes({
      graphqlOperationName: input.operationName,
    }),
    durationMs: input.durationMs,
    statusCode: input.statusCode,
    ...(input.hasErrors ? { errorType: "graphql_errors" } : {}),
  })).catch((error: unknown) => {
    console.warn(
      "[openclinxr:rest] GraphQL operation telemetry failed:",
      error instanceof Error ? error.message : String(error),
    );
  });

}
