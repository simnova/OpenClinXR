import { buildMockBenchmarkReport } from "@test-harness-lib/station-simulation";
import { runEdChestPainSimulation } from "@test-harness-lib/station-simulation";

const started = performance.now();
const result = await runEdChestPainSimulation();
const elapsedMs = Number((performance.now() - started).toFixed(2));

console.log(
  JSON.stringify(
    buildMockBenchmarkReport(result, elapsedMs),
    null,
    2,
  ),
);
