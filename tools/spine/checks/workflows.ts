import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { affectedContext, type Check, fail, logMode, REPO, runCmd, tailOf, tmpDir } from "../lib.js";

/** The actionlint version pinned in mise.toml and in the actionlint workflow's docker tag. */
export const ACTIONLINT_VERSION = "1.7.7";
const ACTIONLINT_INSTALL_HINT = `install actionlint ${ACTIONLINT_VERSION} with mise (pinned in mise.toml): run \`mise install\` in the repo root, or \`mise use actionlint@${ACTIONLINT_VERSION}\``;

export function parseActionlintVersion(output: string): string | undefined {
  return /(\d+\.\d+\.\d+)/.exec(output)?.[1];
}

export function isWorkflowFile(file: string): boolean {
  return file.startsWith(".github/workflows/") && /\.(yml|yaml)$/.test(file);
}

export type WorkflowRunStep = { file: string; job: string; stepName: string; run: string };

/** Every `run:` step in one workflow file, in file order. */
export function runStepsInWorkflow(file: string, text: string): WorkflowRunStep[] {
  const doc = parse(text) as { jobs?: Record<string, { steps?: unknown }> } | null;
  const steps: WorkflowRunStep[] = [];
  for (const [job, def] of Object.entries(doc?.jobs ?? {})) {
    const list = def?.steps;
    if (!Array.isArray(list)) continue;
    for (const step of list) {
      if (step === null || typeof step !== "object") continue;
      const candidate = step as { name?: unknown; run?: unknown };
      if (typeof candidate.run !== "string") continue;
      steps.push({ file, job, stepName: typeof candidate.name === "string" ? candidate.name : "", run: candidate.run });
    }
  }
  return steps;
}

/** Every `run:` step in every workflow under .github/workflows, sorted by file. */
export function workflowRunSteps(): WorkflowRunStep[] {
  const dir = join(REPO, ".github/workflows");
  return readdirSync(dir)
    .filter((name) => /\.(yml|yaml)$/.test(name))
    .sort()
    .flatMap((name) => runStepsInWorkflow(`.github/workflows/${name}`, readFileSync(join(dir, name), "utf8")));
}

/**
 * The named set of set-up steps a workflow may run outside a spine check.
 * Anything else must be a spine invocation, so a push (which runs the full
 * spine in affected mode) runs what CI runs.
 */
export const SETUP_STEP_PATTERNS: readonly { category: string; pattern: RegExp }[] = [
  { category: "install", pattern: /\binstall\b/i },
  { category: "cache", pattern: /\bcache\b/i },
  { category: "python packages", pattern: /python/i },
  { category: "browsers", pattern: /playwright|chromium|browser/i },
  { category: "asset fetch", pattern: /materialize|prefetch|\basset/i },
  { category: "deploy", pattern: /\bdeploy\b/i },
  { category: "uploads", pattern: /\bupload/i },
  { category: "affected-base setup", pattern: /affected base/i },
  { category: "thinning", pattern: /thinning/i },
  { category: "licences", pattern: /licen[cs]es/i },
  { category: "shard aggregator", pattern: /require both|aggregat/i },
];

export const PARITY_GUIDANCE =
  "move the command into a spine check under tools/spine/checks so hooks:pre-push runs it before a push, or name the step for the named setup set in tools/spine/checks/workflows.ts";

function commandLines(run: string): string[] {
  return run
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

/** A command line that runs the spine (directly, through env assignments, or through the heavy slot). */
export function isSpineCommandLine(line: string): boolean {
  return /(?:^|\s)(?:pnpm\s+spine(?:\s|$)|pnpm\s+exec\s+tsx\s+tools\/spine\/run\.ts(?:\s|$)|tsx\s+tools\/spine\/run\.ts(?:\s|$)|heavy-slot\.ts\s+\S+\s+--\s+.*\bspine\b)/.test(
    line,
  );
}

function isSetupStep(step: WorkflowRunStep): boolean {
  return SETUP_STEP_PATTERNS.some(({ pattern }) => pattern.test(step.stepName));
}

/** Steps that are neither named set-up nor pure spine invocations: CI commands a push would not run. */
export function unmirroredRunSteps(steps: readonly WorkflowRunStep[]): WorkflowRunStep[] {
  return steps.filter((step) => {
    if (isSetupStep(step)) return false;
    const lines = commandLines(step.run);
    return lines.length === 0 || !lines.every(isSpineCommandLine);
  });
}

export function unmirroredMessages(steps: readonly WorkflowRunStep[]): string[] {
  return unmirroredRunSteps(steps).map((step) => {
    const offending = commandLines(step.run).find((line) => !isSpineCommandLine(line)) ?? step.run.trim();
    return `${step.file} job ${step.job} step "${step.stepName || "(unnamed)"}" runs \`${offending}\`, which no push runs; ${PARITY_GUIDANCE}`;
  });
}

async function actionlintOrFail(args: string[], what: string): Promise<{ code: number; output: string }> {
  try {
    return await runCmd("actionlint", args, { timeoutMs: 120_000 });
  } catch (error) {
    return fail(`workflows: actionlint is required for ${what} but could not be run (${String(error)}); ${ACTIONLINT_INSTALL_HINT}`);
  }
}

export const workflowsCheck: Check = {
  name: "workflows",
  risk: "A workflow file is invalid, or CI runs a command a push never runs.",
  run: async () => {
    const ctx = affectedContext();
    if (ctx.base !== undefined) {
      const changed = ctx.changed.filter(isWorkflowFile);
      if (changed.length === 0) {
        logMode("workflows", "skipped", `base=${ctx.base} changed=${ctx.changed.length} no workflow files changed`);
        return;
      }
      logMode("workflows", "affected", `base=${ctx.base} workflow change (${changed.slice(0, 3).join(", ")})`);
    } else {
      logMode("workflows", "full", ctx.badBase ? `unusable affected base ${ctx.badBase}` : "no affected base");
    }
    const probe = await actionlintOrFail(["--version"], "the workflows check");
    if (probe.code !== 0) fail(`workflows: actionlint --version exited ${probe.code}; ${ACTIONLINT_INSTALL_HINT}\n${tailOf(probe.output, 10)}`);
    const version = parseActionlintVersion(probe.output);
    if (version !== ACTIONLINT_VERSION) {
      fail(`workflows: actionlint ${version ?? "version unknown"} is on PATH but this check uses ${ACTIONLINT_VERSION} (mise.toml and the actionlint workflow docker tag); ${ACTIONLINT_INSTALL_HINT}`);
    }
    const lint = await actionlintOrFail([], "linting .github/workflows");
    if (lint.code !== 0) fail(`actionlint exited ${lint.code}\n${tailOf(lint.output, 40)}`);
    const offenders = unmirroredMessages(workflowRunSteps());
    if (offenders.length > 0) fail(`workflows: ${offenders.length} CI command(s) a push does not run:\n${offenders.join("\n")}`);
  },
  plant: async () => {
    // (1) Version parsing: the pinned version is recognised, others are not silently accepted.
    if (parseActionlintVersion("1.7.7") !== ACTIONLINT_VERSION) fail("workflows plant: version parse missed the pinned actionlint");
    if (parseActionlintVersion("actionlint 9.9.9") === ACTIONLINT_VERSION) fail("workflows plant: version parse accepted a wrong actionlint version");

    // (2) The pinned version is the one the docker-based workflow and mise.toml name.
    const dockerTag = /rhysd\/actionlint:([0-9][0-9A-Za-z.-]*)/.exec(readFileSync(join(REPO, ".github/workflows/actionlint.yml"), "utf8"))?.[1];
    if (dockerTag !== ACTIONLINT_VERSION) fail(`workflows plant: actionlint.yml docker tag is ${dockerTag ?? "missing"}, this check uses ${ACTIONLINT_VERSION}`);
    const misePin = /^\s*actionlint\s*=\s*"([^"]+)"/m.exec(readFileSync(join(REPO, "mise.toml"), "utf8"))?.[1];
    if (misePin !== ACTIONLINT_VERSION) fail(`workflows plant: mise.toml pins actionlint ${misePin ?? "missing"}, this check uses ${ACTIONLINT_VERSION}`);

    // (3) A real actionlint run rejects a broken workflow file and accepts a sound one.
    const dir = tmpDir("spine-workflows-plant-");
    try {
      const good = join(dir, "good.yml");
      writeFileSync(good, "name: Plant\non: [push]\njobs:\n  plant:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo plant-ok\n");
      const goodRun = await actionlintOrFail([good], "the workflows plant");
      if (goodRun.code !== 0) fail(`workflows plant: actionlint rejected a sound workflow (exit ${goodRun.code})\n${tailOf(goodRun.output, 20)}`);
      const bad = join(dir, "bad.yml");
      writeFileSync(bad, "name: Plant\non: [push]\njobs:\n  plant:\n    runs-on: ubuntu-latest\n    steps:\n      - run: [unclosed\n");
      const badRun = await actionlintOrFail([bad], "the workflows plant");
      if (badRun.code === 0) fail("workflows plant: actionlint accepted a broken workflow file");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // (4) Parity: the old azure-api.yml commands are flagged, the spine form is not.
    const oldAzure = [
      "name: Azure API Build",
      "on: {push: {branches: [main]}}",
      "jobs:",
      "  build-and-smoke:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Build workspace packages the API imports",
      "        run: pnpm exec turbo run build --filter='@openclinxr/api^...'",
      "      - name: Build + smoke Azure API bundle",
      "        run: pnpm --filter @openclinxr/api run smoke:azure",
      "      - name: Build + smoke Azure App Service bundle (hosted Node server with the exam room)",
      "        run: pnpm --filter @openclinxr/api run smoke:azure-node",
      "",
    ].join("\n");
    const oldMessages = unmirroredMessages(runStepsInWorkflow(".github/workflows/azure-api.yml", oldAzure));
    if (oldMessages.length !== 3) fail(`workflows plant: old azure-api.yml produced ${oldMessages.length} parity findings, expected 3:\n${oldMessages.join("\n")}`);
    if (!oldMessages[0]?.includes("turbo run build") || !oldMessages.join("\n").includes("spine check")) {
      fail(`workflows plant: the old azure-api.yml findings do not name the command and the fix:\n${oldMessages.join("\n")}`);
    }
    const newAzure = oldAzure
      .replace("run: pnpm exec turbo run build --filter='@openclinxr/api^...'", "run: pnpm spine --only hosted-api")
      .replaceAll("pnpm --filter @openclinxr/api run smoke:azure-node", "pnpm spine --only hosted-api")
      .replaceAll("pnpm --filter @openclinxr/api run smoke:azure", "pnpm spine --only hosted-api");
    const newMessages = unmirroredMessages(runStepsInWorkflow(".github/workflows/azure-api.yml", newAzure));
    if (newMessages.length !== 0) fail(`workflows plant: the spine form of azure-api.yml was flagged:\n${newMessages.join("\n")}`);
  },
};
