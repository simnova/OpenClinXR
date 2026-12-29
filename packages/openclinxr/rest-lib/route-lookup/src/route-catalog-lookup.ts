/**
 * REST route lookup: by-id access, station-run path building, and pathname
 * matching over the catalog data in route-catalog-data.ts.
 */
import { openClinXrRestRoutes, type OpenClinXrRestRoute, type OpenClinXrRestRouteId } from "@rest-lib/route-catalog";

export const FACULTY_ENCOUNTER_BUNDLE_PROMOTION_PATH = "/faculty/encounter-bundle-promotion";
export const FACULTY_ENCOUNTER_BUNDLE_PROMOTION_PREVIEW_PATH = "/faculty/encounter-bundle-promotion/preview";

type OpenClinXrRestRouteMatch = {
  route: (typeof openClinXrRestRoutes)[number];
  params: {
    stationRunId?: string;
    capabilityId?: string;
    jobId?: string;
    bundleId?: string;
    scenarioId?: string;
    examRunId?: string;
  };
};

export function routeById(routeId: OpenClinXrRestRouteId): Extract<(typeof openClinXrRestRoutes)[number], { id: typeof routeId }> {
  const found = openClinXrRestRoutes.find((candidate) => candidate.id === routeId);
  if (!found) {
    throw new Error(`Unknown REST route: ${routeId}`);
  }

  return found as Extract<(typeof openClinXrRestRoutes)[number], { id: typeof routeId }>;
}

export function buildSessionRoutePath(routeId: OpenClinXrRestRouteId, stationRunId: string): string {
  if (stationRunId.trim().length === 0) {
    throw new Error("stationRunId is required");
  }

  const found = routeById(routeId);
  if (!found.stationRunScoped) {
    throw new Error(`Route ${routeId} is not station-run scoped`);
  }

  return found.path.replace(":stationRunId", encodeURIComponent(stationRunId));
}

export function matchOpenClinXrRestRoute(method: string, pathname: string): OpenClinXrRestRouteMatch | undefined {
  const normalizedMethod = method.toUpperCase();
  const pathSegments = splitPath(pathname);

  for (const candidate of openClinXrRestRoutes) {
    if (candidate.method !== normalizedMethod) {
      continue;
    }

    const params = matchRouteSegments(candidate.path, pathSegments);
    if (params) {
      return { route: candidate, params };
    }
  }

  return undefined;
}

function matchRouteSegments(routePath: string, pathSegments: string[]): OpenClinXrRestRouteMatch["params"] | undefined {
  const routeSegments = splitPath(routePath);
  if (routeSegments.length !== pathSegments.length) {
    return undefined;
  }

  const params: OpenClinXrRestRouteMatch["params"] = {};
  for (let index = 0; index < routeSegments.length; index += 1) {
    const routeSegment = routeSegments[index];
    const pathSegment = pathSegments[index];

    if (routeSegment === ":stationRunId") {
      params.stationRunId = decodePathSegment(pathSegment ?? "");
      continue;
    }
    if (routeSegment === ":capabilityId") {
      params.capabilityId = decodePathSegment(pathSegment ?? "");
      continue;
    }
    if (routeSegment === ":jobId") {
      params.jobId = decodePathSegment(pathSegment ?? "");
      continue;
    }
    if (routeSegment === ":bundleId") {
      params.bundleId = decodePathSegment(pathSegment ?? "");
      continue;
    }
    if (routeSegment === ":scenarioId") {
      params.scenarioId = decodePathSegment(pathSegment ?? "");
      continue;
    }
    if (routeSegment === ":examRunId") {
      params.examRunId = decodePathSegment(pathSegment ?? "");
      continue;
    }

    if (routeSegment !== pathSegment) {
      return undefined;
    }
  }

  return params;
}

function splitPath(pathname: string): string[] {
  return pathname.split(/[?#]/, 1)[0]?.split("/").filter(Boolean) ?? [];
}

function decodePathSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
