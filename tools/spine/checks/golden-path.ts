import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { affectedContext, type Check, fail, logMode, REPO, runCmd, runTurboBuild, tailOf } from "../lib.js";

/**
 * The golden-path acceptance suite: Serenity/JS and Cucumber over the feature
 * files in tests/golden-path. Steps that are not built yet are pending and do
 * not fail. Undefined, ambiguous and failing steps do, but until phase 3 the
 * check only reports them (docs/openclinxr/golden-path-acceptance.md).
 */
const SUITE = "tests/golden-path";
const OUT = join(REPO, ".ci-logs/golden-path");

/** What starts the golden-path workflow on a pull request. A test pins this to the workflow file. */
export const GOLDEN_PATH_TRIGGER_PATHS: readonly string[] = [
  "tests/golden-path/**",
  "tests/openclinxr/helpers/local-auth.ts",
  "tests/openclinxr/helpers/local-http.ts",
  "apps/ui-admin/**",
  "apps/api/**",
  "packages/openclinxr/ui-route-admin/**",
  "packages/openclinxr/ui-route-admin-lib/**",
  "packages/openclinxr/case-authoring/**",
  "packages/openclinxr/auth/**",
  "packages/openclinxr/rest/**",
  "packages/openclinxr/review-workflow/**",
  "packages/openclinxr/review-workflow-lib/**",
  "packages/openclinxr/domain/**",
  "packages/openclinxr/domain-lib/**",
  "packages/openclinxr/graphql/**",
  "packages/openclinxr/exam-assembly/**",
  "packages/openclinxr/exam-assembly-lib/**",
  "packages/openclinxr/data-mongodb/**",
  "packages/openclinxr/xr-sync-client/**",
  "packages/openclinxr/xr-sync-server/**",
  "packages/openclinxr/xr-sync-server-lib/**",
  "packages/openclinxr/rest-lib/**",
  "packages/openclinxr/shared-schemas/**",
  "packages/openclinxr/shared-schemas-lib/**",
  "packages/openclinxr/ui-route-shared/**",
  "packages/openclinxr/ui-shared/**",
  "tools/spine/**",
  ".github/workflows/golden-path.yml",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
];

export function isGoldenPathInput(file: string): boolean {
  return GOLDEN_PATH_TRIGGER_PATHS.some((path) => (path.endsWith("/**") ? file.startsWith(path.slice(0, -2)) : file === path));
}

type ReportStep = { embeddings?: { mime_type: string; data: string }[]; keyword: string; name?: string; hidden?: boolean; result?: { status: string; error_message?: string } };
type ReportFeature = { elements?: { name: string; tags?: { name: string }[]; steps?: ReportStep[] }[] };
export type ScenarioProgress = {
  id: string;
  name: string;
  status: "passed" | "pending" | "failed";
  stepsPassed: number;
  /** The first step that did not pass. */
  stoppedAt?: string;
  steps: { text: string; status: string; error?: string; notes?: string[] }[];
};

const SCENARIO_ID = /^@(GP-\w+)$/;
/** Cucumber skips the steps after one that did not pass, so a skipped step is never a fault by itself. */
const NOT_A_FAULT = new Set(["passed", "pending", "skipped"]);

/** One entry for each scenario in Cucumber's JSON report, in file order. */
export function readProgress(report: readonly ReportFeature[]): ScenarioProgress[] {
  const scenarios = report.flatMap((feature) => feature.elements ?? []).map((element): ScenarioProgress => {
    const ids = (element.tags ?? []).flatMap((tag) => SCENARIO_ID.exec(tag.name)?.[1] ?? []);
    const [id] = ids;
    if (id === undefined || ids.length > 1) return fail(`golden-path: scenario "${element.name}" needs exactly one @GP- tag`);
    // Hooks are hidden; they only matter here when they fail.
    const steps = (element.steps ?? [])
      .map((step) => {
        const error = step.result?.error_message;
        const notes = (step.embeddings ?? [])
          .filter(item => item.mime_type === "text/x.cucumber.log+plain")
          .map(item => Buffer.from(item.data, "base64").toString("utf8"));
        return {
          text: `${step.keyword}${step.name ?? "(hook)"}`.trim(),
          status: step.result?.status ?? "unknown",
          hidden: step.hidden === true,
          ...(notes.length ? { notes } : {}),
          ...(error === undefined ? {} : { error }),
        };
      })
      .filter((step) => !step.hidden || !NOT_A_FAULT.has(step.status))
      .map(({ hidden: _hidden, ...step }) => step);
    const stopped = steps.find((step) => step.status !== "passed");
    let status: ScenarioProgress["status"] = "passed";
    if (steps.some((step) => !NOT_A_FAULT.has(step.status))) status = "failed";
    else if (stopped !== undefined || steps.length === 0) status = "pending";
    return {
      id,
      name: element.name,
      status,
      stepsPassed: steps.filter((step) => step.status === "passed").length,
      ...(stopped === undefined ? {} : { stoppedAt: stopped.text }),
      steps,
    };
  });
  if (scenarios.length === 0) fail("golden-path: no scenario ran");
  const twice = scenarios.find((scenario, index) => scenarios.findIndex((other) => other.id === scenario.id) !== index);
  if (twice !== undefined) fail(`golden-path: @${twice.id} is on more than one scenario`);
  return scenarios;
}

/** One line for the log and GitHub's job summary. */
export function summaryLine(scenarios: readonly ScenarioProgress[]): string {
  const count = (status: ScenarioProgress["status"]) => scenarios.filter((scenario) => scenario.status === status).length;
  const next = scenarios.find((scenario) => scenario.status !== "passed");
  const stop = next === undefined ? "" : `; next: ${next.id} stops at "${next.stoppedAt ?? "no steps"}"`;
  return `Golden path: ${count("passed")} of ${scenarios.length} scenarios pass, ${count("pending")} pending, ${count("failed")} failed${stop}`;
}

/** Every step that is undefined, ambiguous or failing, one line each. */
export function faults(scenarios: readonly ScenarioProgress[]): string[] {
  return scenarios.flatMap((scenario) =>
    scenario.steps
      .filter((step) => !NOT_A_FAULT.has(step.status))
      .map((step) => `${scenario.id} ${step.status}: ${step.text}${step.error === undefined ? "" : ` (${step.error.split("\n")[0]})`}`),
  );
}

/**
 * Blanks every OpenClinXR setting Vite would build into the admin site. With a
 * developer's own API address left in, the suite would write its cases there.
 */
export function localAdminSettings(environment: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return Object.fromEntries(Object.keys(environment).filter((key) => key.startsWith("VITE_OPENCLINXR_")).map((key) => [key, ""]));
}

const ABANDONED_AFTER_MS = 60 * 60_000;

/** Removes the last run's results, so a run that stops early shows none, and work folders that a killed run left. */
export function clearOldOutput(out: string, logs = join(REPO, ".ci-logs")): void {
  mkdirSync(out, { recursive: true });
  for (const name of readdirSync(out)) if (name.endsWith(".json")) rmSync(join(out, name), { force: true });
  for (const name of readdirSync(logs)) {
    if (!/^golden-path-(?:run|plant)-/.test(name)) continue;
    const startedAt = statSync(join(logs, name), { throwIfNoEntry: false })?.mtimeMs;
    if (startedAt !== undefined && Date.now() - startedAt > ABANDONED_AFTER_MS) rmSync(join(logs, name), { recursive: true, force: true });
  }
}

async function runSuite(suite: string, out: string): Promise<ScenarioProgress[]> {
  clearOldOutput(out);
  // Keep the admin bundle and Cucumber output private until this run has finished.
  await runTurboBuild(["@openclinxr/ui-admin^...", "@openclinxr/api...", "@openclinxr/data-mongodb...", "@cellix/server-mongodb-memory-mock...", "@openclinxr/xr-sync-client..."], "golden-path");
  mkdirSync(OUT, { recursive: true });
  const work = mkdtempSync(join(REPO, ".ci-logs/golden-path-run-"));
  try {
    const dist = join(work, "admin");
    const buildAdmin = () =>
      runCmd("pnpm", ["--filter", "@openclinxr/ui-admin", "build", "--outDir", dist], { env: localAdminSettings(process.env) });
    let build = await buildAdmin();
    // Vite locks the project even when two runs have distinct output directories.
    const giveUpAt = Date.now() + 120_000;
    while (build.code !== 0 && build.output.includes("Found another Vite build process") && Date.now() < giveUpAt) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      build = await buildAdmin();
    }
    if (build.code !== 0) fail(`golden-path: admin build failed\n${tailOf(build.output, 40)}`);
    return await runCucumber(suite, work, dist, out);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function runCucumber(suite: string, out: string, dist: string, destination: string): Promise<ScenarioProgress[]> {
  const report = join(out, "report.json");
  const cucumber = join(REPO, "node_modules/@cucumber/cucumber/bin/cucumber.js");
  const result = await runCmd(
    process.execPath,
    ["--import", "tsx", cucumber, "--config", `${suite}/cucumber.mjs`, "--format", `json:${report}`],
    { timeoutMs: 300_000, env: { NODE_USE_ENV_PROXY: "0", GOLDEN_PATH_ADMIN_DIST: dist } },
  );
  let parsed: ReportFeature[];
  try {
    parsed = JSON.parse(readFileSync(report, "utf8")) as ReportFeature[];
  } catch {
    return fail(`golden-path: Cucumber exited ${result.code} without a report\n${tailOf(result.output, 40)}`);
  }
  const scenarios = readProgress(parsed);
  for (const scenario of scenarios) writeFileSync(join(out, `${scenario.id}.json`), `${JSON.stringify(scenario, null, 2)}\n`);
  mkdirSync(destination, { recursive: true });
  for (const file of [...scenarios.map(({ id }) => `${id}.json`), "report.json"]) {
    renameSync(join(out, file), join(destination, file));
  }
  const found = faults(scenarios);
  if (found.length > 0) fail(`golden-path: ${found.length} steps are undefined, ambiguous or failing\n${found.join("\n")}`);
  if (result.code !== 0) fail(`golden-path: Cucumber exited ${result.code}\n${tailOf(result.output, 40)}`);
  return scenarios;
}

/** Runs a changed copy of the suite and expects the fault to be named. */
async function expectFault(label: string, change: (suite: string) => void, expected: string): Promise<void> {
  mkdirSync(join(REPO, ".ci-logs"), { recursive: true });
  const suite = relative(REPO, mkdtempSync(join(REPO, `.ci-logs/golden-path-plant-${label}-`)));
  try {
    cpSync(join(REPO, SUITE), join(REPO, suite), { recursive: true });
    change(join(REPO, suite));
    const message = await runSuite(suite, join(REPO, suite, "out")).then(
      () => "the suite passed",
      (error: unknown) => String(error),
    );
    if (!message.includes(expected)) fail(`planted ${label}: expected "${expected}", got: ${message}`);
  } finally {
    rmSync(join(REPO, suite), { recursive: true, force: true });
  }
}

export const goldenPathCheck: Check = {
  name: "golden-path",
  risk: "A case can no longer travel from a new draft, through a learner's exam, to faculty sign-off.",
  reportOnlyUntil: "phase 3",
  run: async () => {
    const ctx = affectedContext();
    if (ctx.base !== undefined && !ctx.changed.some(isGoldenPathInput)) {
      logMode("golden-path", "skipped", `base=${ctx.base} changed=${ctx.changed.length} no golden-path input changed`);
      return;
    }
    logMode("golden-path", "full", ctx.base === undefined ? "no affected base" : "a golden-path input changed");
    const line = summaryLine(await runSuite(SUITE, OUT));
    console.log(line);
    const jobSummary = process.env["GITHUB_STEP_SUMMARY"];
    if (jobSummary !== undefined) appendFileSync(jobSummary, `${line}\n`);
  },
  plant: async () => {
    // The sentence comes after pending steps, where Cucumber has already stopped running them.
    await expectFault(
      "undefined-step",
      (suite) => appendFileSync(join(suite, "features/ed-chest-pain-rules.feature"), "\n    And nobody has written this step\n"),
      "GP-R4 undefined: And nobody has written this step",
    );
    await expectFault(
      "failing-step",
      (suite) => {
        const steps = join(suite, "src/steps");
        const file = readdirSync(steps).find((name) => name.startsWith("gp-02")) ?? fail("no GP-02 steps to break");
        const source = readFileSync(join(steps, file), "utf8");
        writeFileSync(join(steps, file), source.replace('() => "pending"', '() => { throw new Error("planted failure"); }'));
      },
      "GP-02 failed: Given Avery the approver is signed in to the admin site (Error: planted failure)",
    );
  },
};
