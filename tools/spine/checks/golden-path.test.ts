import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { clearOldOutput, faults, GOLDEN_PATH_TRIGGER_PATHS, goldenPathCheck, isGoldenPathInput, localAdminSettings, readProgress, summaryLine } from "./golden-path.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

type Step = Parameters<typeof readProgress>[0][number]["elements"] extends (infer E)[] | undefined ? E : never;
function scenario(tag: string, statuses: string[], extra: Partial<Step> = {}): Step {
  return {
    name: `Scenario ${tag}`,
    tags: [{ name: "@golden-path" }, { name: tag }],
    steps: statuses.map((status, index) => ({ keyword: "When ", name: `step ${index + 1}`, result: { status } })),
    ...extra,
  };
}

describe("golden-path progress", () => {
  it("reports how far each scenario got and where the next one stops", () => {
    const scenarios = readProgress([
      { elements: [scenario("@GP-01", ["passed", "passed"]), scenario("@GP-02", ["passed", "pending", "skipped"])] },
      { elements: [scenario("@GP-R1", ["pending", "skipped"])] },
    ]);
    expect(scenarios.map(({ id, status, stepsPassed, stoppedAt }) => [id, status, stepsPassed, stoppedAt])).toEqual([
      ["GP-01", "passed", 2, undefined],
      ["GP-02", "pending", 1, "When step 2"],
      ["GP-R1", "pending", 0, "When step 1"],
    ]);
    expect(faults(scenarios)).toEqual([]);
    expect(summaryLine(scenarios)).toBe('Golden path: 1 of 3 scenarios pass, 2 pending, 0 failed; next: GP-02 stops at "When step 2"');
  });

  it.each(["undefined", "ambiguous", "failed"])("counts a step that is %s as a fault, even after a pending one", (status) => {
    const scenarios = readProgress([{ elements: [scenario("@GP-03", ["pending", status])] }]);
    expect(scenarios[0]?.status).toBe("failed");
    expect(faults(scenarios)).toEqual([`GP-03 ${status}: When step 2`]);
  });

  it("leaves hooks out unless one fails", () => {
    const hook = (status: string) => ({ keyword: "Before", hidden: true, result: { status, error_message: "Error: no server\n  at x" } });
    const passing = readProgress([{ elements: [scenario("@GP-04", [], { steps: [hook("passed")] })] }]);
    expect(passing[0]).toMatchObject({ status: "pending", steps: [] });
    const failing = readProgress([{ elements: [scenario("@GP-04", [], { steps: [hook("failed")] })] }]);
    expect(faults(failing)).toEqual(["GP-04 failed: Before(hook) (Error: no server)"]);
  });

  it("refuses a run with no scenarios, a scenario without one id, and an id used twice", () => {
    expect(() => readProgress([])).toThrow("no scenario ran");
    expect(() => readProgress([{ elements: [scenario("@visual", ["passed"])] }])).toThrow("exactly one @GP- tag");
    expect(() => readProgress([{ elements: [scenario("@GP-01", ["passed"]), scenario("@GP-01", ["passed"])] }])).toThrow(
      "@GP-01 is on more than one scenario",
    );
  });
});

describe("golden-path run", () => {
  it("leaves a developer's own API address and sign-in out of the admin site", () => {
    expect(
      localAdminSettings({
        VITE_OPENCLINXR_API_BASE_URL: "http://localhost:3377",
        VITE_OPENCLINXR_ENTRA_TENANT_ID: "tenant",
        PATH: "/usr/bin",
      }),
    ).toEqual({ VITE_OPENCLINXR_API_BASE_URL: "", VITE_OPENCLINXR_ENTRA_TENANT_ID: "" });
  });

  it("clears the last results and abandoned work, and keeps a run that is still going", () => {
    const logs = mkdtempSync(join(tmpdir(), "golden-path-test-"));
    try {
      const out = join(logs, "golden-path");
      for (const name of ["golden-path", "golden-path-run-old", "golden-path-run-now", "golden-path-plant-old", "other-old"]) mkdirSync(join(logs, name));
      writeFileSync(join(out, "GP-01.json"), "{}");
      const twoHoursAgo = Date.now() / 1000 - 7_200;
      for (const name of ["golden-path-run-old", "golden-path-plant-old", "other-old"]) utimesSync(join(logs, name), twoHoursAgo, twoHoursAgo);
      clearOldOutput(out, logs);
      expect(existsSync(join(out, "GP-01.json"))).toBe(false);
      expect(existsSync(join(logs, "golden-path-run-old"))).toBe(false);
      expect(existsSync(join(logs, "golden-path-plant-old"))).toBe(false);
      expect(existsSync(join(logs, "golden-path-run-now"))).toBe(true);
      expect(existsSync(join(logs, "other-old"))).toBe(true);
    } finally {
      rmSync(logs, { recursive: true, force: true });
    }
  });
});

describe("golden-path check", () => {
  it("only reports until phase 3", () => {
    expect(goldenPathCheck.reportOnlyUntil).toBe("phase 3");
  });

  it("starts the workflow for the same files that start the check before a push", () => {
    const workflow = parse(readFileSync(join(REPO_ROOT, ".github/workflows/golden-path.yml"), "utf8")) as {
      on?: { pull_request?: { paths?: string[] } };
    };
    expect(workflow.on?.pull_request?.paths).toEqual([...GOLDEN_PATH_TRIGGER_PATHS]);
    expect(isGoldenPathInput("tests/golden-path/src/steps/shared.steps.ts")).toBe(true);
    expect(isGoldenPathInput("apps/ui-admin/src/main.tsx")).toBe(true);
    expect(isGoldenPathInput("apps/api/src/index.ts")).toBe(true);
    expect(isGoldenPathInput("tests/openclinxr/helpers/local-http.ts")).toBe(true);
    expect(isGoldenPathInput("packages/openclinxr/case-authoring/src/index.ts")).toBe(true);
    expect(isGoldenPathInput("packages/openclinxr/ui-route-shared/src/admin-api-client.ts")).toBe(true);
    expect(isGoldenPathInput("pnpm-lock.yaml")).toBe(true);
    expect(isGoldenPathInput("tests/openclinxr/helpers/admin-serve.ts")).toBe(false);
  });
});
