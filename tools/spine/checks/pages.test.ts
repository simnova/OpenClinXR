import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { isPagesInput, PAGES_TRIGGER_PATHS } from "./pages.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

describe("pages inputs", () => {
  it("matches the trigger paths in pages.yml exactly", () => {
    const workflow = parse(readFileSync(join(REPO_ROOT, ".github/workflows/pages.yml"), "utf8")) as {
      on?: { push?: { paths?: string[] } };
    };
    expect(workflow?.on?.push?.paths).toEqual([...PAGES_TRIGGER_PATHS]);
  });

  it("covers docs, the README, the evidence tools and the workflow itself", () => {
    expect(isPagesInput("docs/progress.html")).toBe(true);
    expect(isPagesInput("README.md")).toBe(true);
    expect(isPagesInput("tools/openclinxr/evidence/sync-github-pages-evidence-links.ts")).toBe(true);
    expect(isPagesInput(".github/workflows/pages.yml")).toBe(true);
  });

  it("does not cover unrelated source or other workflows", () => {
    expect(isPagesInput("apps/api/src/index.ts")).toBe(false);
    expect(isPagesInput("packages/openclinxr/rest/src/index.ts")).toBe(false);
    expect(isPagesInput(".github/workflows/ci.yml")).toBe(false);
    expect(isPagesInput("docs2/progress.html")).toBe(false);
    expect(isPagesInput("tools/spine/checks/pages.ts")).toBe(false);
  });
});
