import { nodeConfig } from "@cellix/config-vitest/node";
import { worktreeExcludePatterns } from "@cellix/config-vitest/worktree-excludes";
import { defaultExclude, defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  nodeConfig,
  defineConfig({
    test: {
      include: ["src/**/*.integration.test.ts"],
      exclude: [...defaultExclude, ...worktreeExcludePatterns],
    },
  }),
);
