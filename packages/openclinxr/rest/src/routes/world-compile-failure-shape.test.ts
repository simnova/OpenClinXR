import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ApiApplication } from "../api-application.js";
import { registerWorldCompileRoutes } from "./world-compile-routes.js";

const SCENARIO_ID = "peds_asthma_parent_anxiety_v1";

function evidenceFixtureSource(): string {
  return path.resolve(
    import.meta.dirname,
    "..",
    "..",
    "..",
    "..",
    "..",
    "docs",
    "openclinxr",
    "encounter-materialization-evidence-peds-asthma-parent-anxiety-2026-05-28.json",
  );
}

function composeWithPriorEvidence() {
  const repoRoot = mkdtempSync(path.join(tmpdir(), "world-compile-shaped-"));
  const priorDir = path.join(repoRoot, "docs", "openclinxr");
  mkdirSync(priorDir, { recursive: true });
  cpSync(
    evidenceFixtureSource(),
    path.join(priorDir, "encounter-materialization-evidence-peds-asthma-parent-anxiety-2026-05-28.json"),
  );
  return ApiApplication.create()
    .withContext(undefined, {})
    .withCoreMiddleware()
    .withRoutes((app) => {
      registerWorldCompileRoutes(app, { repoRoot: () => repoRoot, persistence: {} });
    })
    .build();
}

describe("world-compile failure shape", () => {
  it("a failing compile load is a shaped world_compile_failed 500, not an unshaped Hono 500", async () => {
    const composed = composeWithPriorEvidence();
    const res = await composed.app.request("/internal/world-compile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenarioId: SCENARIO_ID }),
    });
    expect(res.status).toBe(500);
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    expect(body.error).toBe("world_compile_failed");
  });
});
