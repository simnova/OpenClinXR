import { nodeConfig } from "@cellix/config-vitest/node";
import { worktreeExcludePatterns } from "@cellix/config-vitest/worktree-excludes";
import { defaultExclude, defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  nodeConfig,
  defineConfig({
    test: {
      testTimeout: 30_000,
      hookTimeout: 60_000,
      include: ["src/**/*.integration.test.ts"],
      exclude: [...defaultExclude, ...worktreeExcludePatterns],
    },
  }),
);
