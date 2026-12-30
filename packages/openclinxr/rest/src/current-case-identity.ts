import { authoredContentIdentity } from "@openclinxr/domain";
import { resolveScenarioById, type ScenarioCatalogPort } from "@openclinxr/scenario-runtime";
import type { ApiPersistenceSink } from "./api-types.js";

export type CurrentCaseSnapshot = {
  authoredContentIdentity?: string;
  version?: number;
};

/** Identity and version of the case as it stands now (saved case first, then the shipped one); both absent for an unknown id. */
export async function currentCaseSnapshot(
  scenarioId: string,
  persistence: Pick<ApiPersistenceSink, "getAuthoredScenario">,
): Promise<CurrentCaseSnapshot> {
  const port: ScenarioCatalogPort = {};
  if (persistence.getAuthoredScenario) {
    port.getAuthoredScenario = persistence.getAuthoredScenario.bind(persistence);
  }
  const entry = await resolveScenarioById(scenarioId, port);
  if (!entry) {
    return {};
  }
  return { authoredContentIdentity: authoredContentIdentity(entry.scenario), version: entry.scenario.version };
}
