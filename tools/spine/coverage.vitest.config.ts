import { join } from "node:path";
import { defaultClientConditions, defaultServerConditions, loadConfigFromFile } from "vite";
import { defineConfig, mergeConfig } from "vitest/config";

/**
 * The package's own Vitest settings, with workspace imports read from `src/`. Package tests import
 * the built package, and coverage recorded there never reaches the source files Sonar judges.
 */
const own = await loadConfigFromFile({ command: "serve", mode: "test" }, join(process.cwd(), "vitest.config.ts"));
if (own === null) throw new Error(`no vitest.config.ts in ${process.cwd()}`);

export default mergeConfig(
  own.config,
  defineConfig({
    ssr: { resolve: { conditions: [...defaultServerConditions, "openclinxr-source"] } },
    resolve: { conditions: [...defaultClientConditions, "openclinxr-source"] },
    test: { coverage: { allowExternal: true } },
  }),
);
