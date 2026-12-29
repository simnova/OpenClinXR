import { nodeConfig } from "@cellix/config-vitest/node";
import { worktreeExcludePatterns } from "@cellix/config-vitest/worktree-excludes";
import { defaultExclude, defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  nodeConfig,
  defineConfig({
    test: {
      exclude: [...defaultExclude, ...worktreeExcludePatterns, "**/*.integration.test.ts"],
    },
  }),
);
