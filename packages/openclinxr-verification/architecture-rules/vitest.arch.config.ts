import { archConfig } from "@cellix/config-vitest/arch";
import { defaultClientConditions, defaultServerConditions } from "vite";
import { defineConfig, mergeConfig } from "vitest/config";

// RI11: arch tests import the checker parts by package name. Direct
// runners that bypass turbo (agentic hook runner path-scoped lane,
// test-touched) must not depend on a prior build of the parts, so resolve
// the `openclinxr-source` condition here (turbo `architecture` still
// builds the parts first via ^build).
export default mergeConfig(
  archConfig,
  defineConfig({
    ssr: { resolve: { conditions: [...defaultServerConditions, "openclinxr-source"] } },
    resolve: { conditions: [...defaultClientConditions, "openclinxr-source"] },
  }),
);
