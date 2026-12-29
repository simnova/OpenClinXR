import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { affectedContext, type Check, fail, logMode, REPO, runCmd, tailOf } from "../lib.js";

/**
 * The Pages workflow's trigger paths, copied from pages.yml. A test pins the
 * copy to the workflow file, so the two cannot drift apart silently.
 */
export const PAGES_TRIGGER_PATHS: readonly string[] = [
  "docs/**",
  "README.md",
  "tools/openclinxr/evidence/**",
  ".github/workflows/pages.yml",
];

/** Whether a changed file is one of the Pages validate inputs. */
export function isPagesInput(file: string): boolean {
  return PAGES_TRIGGER_PATHS.some((trigger) => (trigger.endsWith("/**") ? file.startsWith(trigger.slice(0, -2)) : file === trigger));
}

export const pagesCheck: Check = {
  name: "pages",
  risk: "The public site links to a page or evidence file that does not exist.",
  run: async () => {
    const ctx = affectedContext();
    if (ctx.base !== undefined) {
      const relevant = ctx.changed.filter(isPagesInput);
      if (relevant.length === 0) {
        logMode("pages", "skipped", `base=${ctx.base} changed=${ctx.changed.length} no Pages inputs changed (${PAGES_TRIGGER_PATHS.join(", ")})`);
        return;
      }
      logMode("pages", "affected", `base=${ctx.base} Pages input changed (${relevant.slice(0, 3).join(", ")})`);
    } else {
      logMode("pages", "full", ctx.badBase ? `unusable affected base ${ctx.badBase}` : "no affected base");
    }
    const result = await runCmd("pnpm", ["pages:sync-validate"], { timeoutMs: 300_000 });
    if (result.code !== 0) fail(`pages:sync-validate exited ${result.code}\n${tailOf(result.output, 40)}`);
  },
  plant: async () => {
    // (1) The input classifier names the Pages triggers and nothing outside them.
    for (const file of ["docs/progress.html", "docs/openclinxr/x.html", "README.md", "tools/openclinxr/evidence/check-github-pages-site.ts", ".github/workflows/pages.yml"]) {
      if (!isPagesInput(file)) fail(`pages plant: ${file} is a Pages input but was judged irrelevant`);
    }
    for (const file of ["apps/api/src/index.ts", "packages/openclinxr/rest/src/index.ts", "docs2/progress.html", "tools/spine/checks/pages.ts", ".github/workflows/ci.yml"]) {
      if (isPagesInput(file)) fail(`pages plant: ${file} is not a Pages input but was judged relevant`);
    }
    // (2) The copied trigger list still matches the workflow that triggers on it.
    const workflow = parse(readFileSync(join(REPO, ".github/workflows/pages.yml"), "utf8")) as {
      on?: { push?: { paths?: string[] } };
    };
    const paths = workflow?.on?.push?.paths;
    if (!paths || paths.join("\n") !== PAGES_TRIGGER_PATHS.join("\n")) {
      fail(`pages plant: trigger paths in pages.yml (${(paths ?? []).join(", ")}) no longer match this check (${PAGES_TRIGGER_PATHS.join(", ")}); update both together`);
    }
  },
};
