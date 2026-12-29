import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { compileRecipeGraph } from "./compile.js";

it("compiles a full case in under 20 seconds", { timeout: 60_000 }, async () => {
  const runDir = mkdtempSync(join(tmpdir(), "rg-compile-perf-"));
  try {
    const started = performance.now();
    await compileRecipeGraph("ob_headache_preeclampsia_triage_v1", { runDir, overrides: { schema: "openclinxr.recipe-overrides.v1", actors: {} } });
    expect(performance.now() - started).toBeLessThan(20_000);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
