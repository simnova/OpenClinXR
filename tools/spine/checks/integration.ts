import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { affectedContext, type Check, fail, logMode, REPO, relevanceForTargets, runCmd, runTurboBuild, tailOf, workspacePackagesOrEmpty } from "../lib.js";
import { passedFilesPerRun } from "../vitest-summary.js";

/** The packages whose tests start a real MongoDB server, and the API whose start-up test uses one. */
export const DATABASE_PACKAGES: readonly string[] = [
  "@openclinxr/data-mongodb",
  "@openclinxr/data-sources-mongoose-models",
  "@cellix/server-mongodb-memory-mock",
  "@openclinxr/api",
];
/** One summary line each: the three packages above, then the API start-up test. */
const SUITES = 4;
const API_START_TEST = "tools/openclinxr/api-mongo-boot.integration.test.ts";

/** The tests `pnpm test:integration` runs. They have their own settings, so the unit check leaves them out. */
export const integrationCheck: Check = {
  name: "integration",
  risk: "Exam records are lost or read back wrong when a real database is used, or faculty cannot review a hosted exam.",
  run: async () => {
    const ctx = affectedContext();
    if (ctx.base !== undefined && ctx.globalReason === undefined && !ctx.changed.includes(API_START_TEST)) {
      const packages = workspacePackagesOrEmpty();
      const relevance =
        packages.length === 0
          ? { relevant: true, reason: "workspace graph unavailable; running" }
          : relevanceForTargets(ctx.changed, packages, [...DATABASE_PACKAGES]);
      if (!relevance.relevant) {
        logMode("integration", "skipped", `base=${ctx.base} changed=${ctx.changed.length} ${relevance.reason}`);
        return;
      }
      logMode("integration", "affected", `base=${ctx.base} ${relevance.reason}`);
    } else {
      logMode("integration", "full", ctx.globalReason ?? (ctx.badBase ? `unusable affected base ${ctx.badBase}` : "no affected base"));
    }
    // The build check covers only what the change reaches, which can leave out the packages tested here.
    await runTurboBuild([...DATABASE_PACKAGES], "integration");
    // The second drives the real API: a learner finishes a hosted exam and faculty replay, score and sign it.
    const [result, review] = await Promise.all([
      runCmd("pnpm", ["test:integration"], { timeoutMs: 600_000 }),
      runCmd("pnpm", ["--filter", "@openclinxr/api", "smoke:review"], { timeoutMs: 300_000 }),
    ]);
    if (review.code !== 0 || !review.output.includes("review-smoke passed")) {
      fail(`integration: the hosted exam's faculty review exited ${review.code}\n${tailOf(review.output, 20)}`);
    }
    if (result.code !== 0) fail(`pnpm test:integration exited ${result.code}\n${tailOf(result.output, 60)}`);
    const passed = passedFilesPerRun(result.output).length;
    if (passed !== SUITES) {
      fail(`integration: ${passed} of ${SUITES} suites reported passing test files; refusing to read a missing suite as a pass\n${tailOf(result.output, 40)}`);
    }
  },
  plant: async () => {
    const dir = join(REPO, "packages/openclinxr/data-mongodb/src/spine-plant");
    mkdirSync(dir, { recursive: true });
    try {
      writeFileSync(join(dir, "planted.integration.test.ts"), "import { expect, it } from 'vitest';\nit('planted lost record', () => { expect(0).toBe(1); });\n");
      const result = await runCmd("pnpm", ["exec", "vitest", "run", "--root", ".", "--config", "vitest.integration.config.ts", "spine-plant"], {
        cwd: join(REPO, "packages/openclinxr/data-mongodb"),
        timeoutMs: 120_000,
      });
      if (result.code === 0) fail("the database test settings accepted a failing test");
      if (!result.output.includes("planted lost record")) fail(`integration plant failed for the wrong reason\n${tailOf(result.output, 20)}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
};
