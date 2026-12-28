import { availableParallelism } from "node:os";
import { nodeConfig } from "@cellix/config-vitest/node";
import { defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  nodeConfig,
  defineConfig({
    test: {
      environment: "jsdom",
      setupFiles: ["./vitest.setup.ts"],
      // Matches apps/ui-admin, which these panels and their tests came from.
      // Full-page renders that take seconds here take several times longer on a CI runner.
      testTimeout: 60_000,
      maxWorkers: Math.max(1, Math.min(2, Math.floor(availableParallelism() / 2))),
    },
  }),
);
