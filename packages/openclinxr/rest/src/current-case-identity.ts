import { authoredContentIdentity } from "@openclinxr/domain";
import { resolveScenarioById, type ScenarioCatalogPort } from "@openclinxr/scenario-runtime";
import type { ApiPersistenceSink } from "./api-types.js";

/** Content identity of the case as it stands now (saved case first, then the shipped one); undefined for an unknown id. */
export async function currentCaseIdentity(
  scenarioId: string,
  persistence: Pick<ApiPersistenceSink, "getAuthoredScenario">,
): Promise<string | undefined> {
  const port: ScenarioCatalogPort = {};
  if (persistence.getAuthoredScenario) {
    port.getAuthoredScenario = persistence.getAuthoredScenario.bind(persistence);
  }
  const entry = await resolveScenarioById(scenarioId, port);
  return entry ? authoredContentIdentity(entry.scenario) : undefined;
}
