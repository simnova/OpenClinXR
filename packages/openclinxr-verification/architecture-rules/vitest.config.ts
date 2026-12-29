import { nodeConfig } from "@cellix/config-vitest/node";
import { defaultClientConditions, defaultServerConditions } from "vite";
import { defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  nodeConfig,
  defineConfig({
    // RI11: see vitest.arch.config.ts — direct runners resolve the parts
    // from source instead of requiring a prior turbo build.
    ssr: { resolve: { conditions: [...defaultServerConditions, "openclinxr-source"] } },
    resolve: { conditions: [...defaultClientConditions, "openclinxr-source"] },
    test: {
      globals: true,
    },
  }),
);
