import { type AuthIdentity, canReadStationRun, hasFacultyAccess } from "@openclinxr/auth";
import type { ApiAppContext } from "./api-app-context.js";
import { currentCaseSnapshot } from "./current-case-identity.js";

const DENIED = { status: 403, body: { error: "forbidden", reason: "run_ownership_required" } } as const;

/**
 * Who may read a run that can come from storage. The owner list lives in memory, so after a
 * server restart it is empty while the saved runs are still there. A learner is then the owner
 * only when the run id is exactly the one the server gives that learner for a case it knows;
 * comparing the ending alone would let `x` read the run of `b_x`.
 */
export async function denyUnlessRunReadable(
  ctx: Pick<ApiAppContext, "sessionOwners" | "persistence">,
  identity: AuthIdentity,
  stationRunId: string,
): Promise<{ status: 403; body: { error: string; reason: string } } | undefined> {
  const owner = ctx.sessionOwners.get(stationRunId);
  if (owner) return canReadStationRun(identity, owner) ? undefined : DENIED;
  if (hasFacultyAccess(identity)) return undefined;
  const learnerId = identity.learnerId?.trim() || identity.subject.trim();
  const prefix = "run_";
  const suffix = `_${learnerId}`;
  if (learnerId === "" || !stationRunId.startsWith(prefix) || !stationRunId.endsWith(suffix)) return DENIED;
  const scenarioId = stationRunId.slice(prefix.length, -suffix.length);
  if (scenarioId === "") return DENIED;
  const { version } = await currentCaseSnapshot(scenarioId, ctx.persistence);
  return version === undefined ? DENIED : undefined;
}
