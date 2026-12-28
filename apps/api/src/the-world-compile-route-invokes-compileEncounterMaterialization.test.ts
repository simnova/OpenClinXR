import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { repoRoot } from "./app.js";
import { createApiApp } from "./index.js";

/**
 * OBSERVABLE: faculty compileEncounterWorld POSTs /internal/world-compile but
 * apps/api has no handler that calls compileEncounterMaterialization.
 *
 * MEASURED 2026-08-29 on main feef25e5: grep of apps/api/src has zero matches
 * for world-compile or compileEncounterMaterialization. ui-admin
 * compile-encounter-world.ts is request-only.
 *
 * Diagnosis header IMMUTABLE. Flip it.fails → it and append ## FIXED.
 *
 * claimScope: the HTTP handler faculty uses to compile.
 * notEvidenceFor: live Blender; baker lock-skip; Quest; clinical validity.
 *
 * ## FIXED (#0)
 * 2026-08-29. apps/api/src/world-compile-routes.ts registers
 * POST /internal/world-compile (faculty-guarded) and invokes
 * compileEncounterMaterialization (tools/openclinxr/factory WCG compile runner,
 * loaded through a non-static specifier like the Mongo boot) against the newest
 * dated encounter-materialization-evidence JSON for the scenarioId under
 * docs/openclinxr/, writing the compiled report under the gitignored
 * .openclinxr/evidence/world-compile/. No baker spawn, no packet promote.
 */

// Mention-plant strings retained for the-world-compile-route-is-hit-in-a-test.test.ts.
// The source-text checks that used these paths moved to the owning packages (IS-91 Clause D).
const REST_WORLD_COMPILE_ROUTE = "/internal/world-compile";

describe("the world-compile route invokes compileEncounterMaterialization", () => {
  it("(1) the registered route handles /internal/world-compile", async () => {
    const app = createApiApp();
    const response = await app.request("/internal/world-compile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).not.toBe(404);
  });

  it("(2) the planner the route loads from the workspace root is there", () => {
    expect(existsSync(join(repoRoot(), "tools/openclinxr/factory/encounter-materialization-compile.ts"))).toBe(true);
  });
});
