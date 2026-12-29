import { validateRunRecord } from "@xr-capacity-lib/core";
import type { CapacityRun } from "@xr-capacity-lib/core";

export const MAX_IMPORT_BYTES = 1024 * 1024;
export function importRunJson(text: string): CapacityRun {
  if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) throw new Error("Run exceeds the 1 MiB import limit.");
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error("Choose a valid JSON run file."); }
  const result = validateRunRecord(value);
  if (!result.ok) throw new Error(`Invalid run: ${result.errors.slice(0, 4).join("; ")}`);
  // A fresh owned record, with no imported precomputed evaluation/outcome fields.
  const run = result.run;
  return structuredClone({ schema: run.schema, id: run.id, evidenceClass: run.evidenceClass, provenance: run.provenance, startedAt: run.startedAt, endedAt: run.endedAt, environment: run.environment, configuration: run.configuration, nativeSession: run.nativeSession, profile: run.profile, metrics: run.metrics, artifacts: run.artifacts, status: run.status, ringDroppedSamples: run.ringDroppedSamples });
}
