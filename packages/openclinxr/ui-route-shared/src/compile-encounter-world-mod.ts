import {
  FACULTY_ENCOUNTER_BUNDLE_PROMOTION_PATH as PROMOTION_PATH,
  FACULTY_ENCOUNTER_BUNDLE_PROMOTION_PREVIEW_PATH as PROMOTION_PREVIEW_PATH,
} from "@openclinxr/rest/route-catalog";
import type {
  AdminControlPlaneClientOptions,
  FacultyEncounterBundlePromotionSelection,
} from "./admin-api-client-types.js";

/**
 * Faculty world-compile request: POSTs the featured scenario to
 * /internal/world-compile. Request-only surface; the API route's
 * compileEncounterMaterialization invoke and baker split are later lanes.
 *
 * Lives in its own module (re-exported from api-client.js) to keep api-client.ts
 * within its 600-line zone budget.
 */
export async function compileEncounterWorld(
  input: {
    scenarioId: string;
    compileNodes?: unknown[];
    facultyLocks?: unknown[];
    infinigenPrompt?: string;
    removedNodeIds?: string[];
    stationPayloads?: Partial<Record<string, Record<string, unknown>>>;
  },
  options: Pick<AdminControlPlaneClientOptions, "baseUrl" | "fetch" | "accessToken" | "getAccessToken"> = {},
): Promise<Record<string, unknown>> {
  const baseUrl = (options.baseUrl ?? import.meta.env["VITE_OPENCLINXR_API_BASE_URL"] ?? "").replace(/\/$/, "");
  const fetcher = options.fetch ?? fetch;
  const token = options.getAccessToken ? await options.getAccessToken() : options.accessToken;
  const authHeaders =
    typeof token === "string" && token.trim().length > 0
      ? { authorization: `Bearer ${token.trim()}` }
      : {};
  const url = `${baseUrl}/internal/world-compile`;
  const response = await fetcher(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders },
    body: JSON.stringify({
      scenarioId: input.scenarioId,
      ...(input.compileNodes ? { compileNodes: input.compileNodes } : {}),
      ...(input.facultyLocks ? { facultyLocks: input.facultyLocks } : {}),
      ...(input.infinigenPrompt ? { infinigenPrompt: input.infinigenPrompt } : {}),
      ...(input.removedNodeIds ? { removedNodeIds: input.removedNodeIds } : {}),
      ...(input.stationPayloads ? { stationPayloads: input.stationPayloads } : {}),
    }),
  });

  if (!response.ok) {
    const errorBody = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    const errorCode = readErrorCode(errorBody);
    const { reason } = errorBody;
    if (errorCode === "outdated_faculty_locks" && typeof reason === "string") {
      throw new Error(reason);
    }
    throw new Error(`OpenClinXR admin API request failed: POST ${url} ${response.status} ${errorCode}`);
  }

  return response.json() as Promise<Record<string, unknown>>;
}

async function post<TResponse = unknown>(
  fetcher: typeof fetch,
  baseUrl: string,
  path: string,
  body: Record<string, unknown>,
  authHeaders: Record<string, string> = {},
): Promise<TResponse> {
  const url = `${baseUrl}${path}`;
  const response = await fetcher(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorBody = await response.json().catch(() => ({}));
    const errorCode = readErrorCode(errorBody);
    throw new Error(`OpenClinXR admin API request failed: POST ${url} ${response.status} ${errorCode}`);
  }

  return response.json() as Promise<TResponse>;
}

function readErrorCode(errorBody: unknown): string {
  if (typeof errorBody !== "object" || errorBody === null) {
    return "unknown_error";
  }
  const code: unknown = (errorBody as { error?: unknown }).error;
  return typeof code === "string" ? code : "unknown_error";
}

function facultyPromotionBody(input: FacultyEncounterBundlePromotionSelection): Record<string, unknown> {
  return {
    scenarioId: input.scenarioId,
    stationId: input.stationId,
    scenarioReviewIdentity: input.scenarioReviewIdentity,
    expectedScenarioReviewIdentity: input.expectedScenarioReviewIdentity,
    assetStoreKind: "azurite_blob",
    members: [...input.members],
  };
}

export function encounterBundlePromotionMethods(context: {
  fetcher: typeof fetch;
  baseUrl: string;
  authHeaders: () => Promise<Record<string, string>>;
}): Pick<
  import("./admin-api-client-types.js").AdminControlPlaneClient,
  "previewFacultyEncounterBundlePromotion" | "promoteFacultyEncounterBundle"
> {
  const { fetcher, baseUrl, authHeaders } = context;
  return {
    previewFacultyEncounterBundlePromotion: async (input) =>
      post(
        fetcher,
        baseUrl,
        PROMOTION_PREVIEW_PATH,
        facultyPromotionBody(input),
        await authHeaders(),
      ),
    promoteFacultyEncounterBundle: async (input) =>
      post(
        fetcher,
        baseUrl,
        PROMOTION_PATH,
        facultyPromotionBody(input),
        await authHeaders(),
      ),
  };
}
