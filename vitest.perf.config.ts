import { nodeConfig } from "@cellix/config-vitest/node";
import { defineConfig } from "vitest/config";

/** Tests of speed, one file at a time so they do not slow each other down. mergeConfig would add every other test to `include`. */
export default defineConfig({
  ...nodeConfig,
  test: { ...nodeConfig.test, include: ["**/*.perf.test.ts"], fileParallelism: false, testTimeout: 60_000 },
});
