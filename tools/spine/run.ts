import { adminUiCheck } from "./checks/admin-ui.js";
import { actorCheck } from "./checks/actor.js";
import { architectureCheck } from "./checks/architecture.js";
import { assetsCheck } from "./checks/assets.js";
import { auditCheck } from "./checks/audit.js";
import { buildCheck } from "./checks/build.js";
import { examReviewCheck } from "./checks/exam-review.js";
import { factoryTableCheck } from "./checks/factory-table.js";
import { hygieneCheck } from "./checks/hygiene.js";
import { hostedApiCheck } from "./checks/hosted-api.js";
import { integrationCheck } from "./checks/integration.js";
import { licencesCheck } from "./checks/licences.js";
import { pagesCheck } from "./checks/pages.js";
import { pythonCheck } from "./checks/python.js";
import { referencesCheck } from "./checks/references.js";
import { replayCheck } from "./checks/replay.js";
import { siteCheck } from "./checks/site.js";
import { snykCheck } from "./checks/snyk.js";
import { sonarCoverageCheck } from "./checks/sonar.js";
import { toolSafetyCheck } from "./checks/tool-safety.js";
import { typecheckCheck } from "./checks/typecheck.js";
import { unitCheck } from "./checks/unit.js";
import { workflowsCheck } from "./checks/workflows.js";
import { join } from "node:path";
import { affectedContext, type Check, REPO, workspacePackagesOrEmpty } from "./lib.js";
import { checkCaptureStorage, emitReport, formatPassLine, newCheckCapture, type CheckOutcome } from "./report.js";
import {
  checksForList,
  checksForShard,
  describeSpineSchedule,
  detectedCpuCount,
  exitCodeForResults,
  formatSummary,
  parseSpineConcurrency,
  runScheduledChecks,
  useParallelScheduler,
  withBuildIfNeeded,
} from "./scheduler.js";

/** Loaded on demand: it imports built packages, which do not exist before the build check runs. */
const macCheck: Check = {
  name: "mac",
  risk: "The asset factory can no longer bake a patient or equipment.",
  run: async () => (await import("./checks/mac.js")).macCheck.run(),
  plant: async () => (await import("./checks/mac.js")).macCheck.plant(),
};

const ALL: Check[] = [
  buildCheck,
  typecheckCheck,
  unitCheck,
  adminUiCheck,
  pythonCheck,
  examReviewCheck,
  actorCheck,
  replayCheck,
  licencesCheck,
  auditCheck,
  snykCheck,
  factoryTableCheck,
  siteCheck,
  pagesCheck,
  referencesCheck,
  toolSafetyCheck,
  hygieneCheck,
  assetsCheck,
  architectureCheck,
  integrationCheck,
  hostedApiCheck,
  workflowsCheck,
];

function usage(): never {
  console.error("usage: spine [--only <name>] [--shard unit|suite] [--checks a,b,c] [--plant <name>] [--risks]");
  console.error(`checks: ${[...ALL.map((c) => c.name), "mac", "sonar-coverage"].join(", ")}`);
  process.exit(2);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "--risks") {
    for (const check of [...ALL, macCheck, sonarCoverageCheck]) console.log(`${check.name.padEnd(14)}${check.risk}`);
    return;
  }
  const onlyIndex = args.indexOf("--only");
  const plantIndex = args.indexOf("--plant");
  const shardIndex = args.indexOf("--shard");
  const checksIndex = args.indexOf("--checks");
  if ([onlyIndex, plantIndex, shardIndex, checksIndex].filter((index) => index >= 0).length > 1) usage();
  if (plantIndex >= 0) {
    const name = args[plantIndex + 1];
    const check = [...ALL, macCheck, sonarCoverageCheck].find((c) => c.name === name);
    if (!name || !check) usage();
    const start = Date.now();
    try {
      await check.plant();
      console.log(`plant ${name} PASS (planted break was caught, ${((Date.now() - start) / 1000).toFixed(1)}s)`);
    } catch (error) {
      console.log(`plant ${name} FAIL (planted break was NOT caught, ${((Date.now() - start) / 1000).toFixed(1)}s) :: ${String(error)}`);
      process.exit(1);
    }
    return;
  }
  let selected = ALL;
  let shardName: string | undefined;
  let checksArgUsed = false;
  let buildPrepended = false;
  if (onlyIndex >= 0) {
    const name = args[onlyIndex + 1];
    if (name === "mac") {
      selected = [macCheck];
    } else if (name === "sonar-coverage") {
      // Dedicated-workflow check (sonar.yml), not in ALL: a full local spine
      // must not re-run every package test under coverage (like mac).
      selected = [sonarCoverageCheck];
    } else {
      const check = ALL.find((c) => c.name === name);
      if (!name || !check) usage();
      selected = [check];
    }
  } else if (shardIndex >= 0 || checksIndex >= 0) {
    // CI split jobs (is83): a shard/checks subset reuses the same check
    // objects and affected-mode logic, then runs sequentially on its own
    // runner (forced below), so heavy checks never overlap in one machine.
    let names: string[];
    if (shardIndex >= 0) {
      const raw = args[shardIndex + 1];
      const found = raw !== undefined ? checksForShard(raw) : undefined;
      if (raw === undefined || found === undefined) usage();
      shardName = raw;
      names = found;
    } else {
      const raw = args[checksIndex + 1];
      const found = raw !== undefined ? checksForList(raw, ALL.map((c) => c.name)) : undefined;
      if (found === undefined) usage();
      checksArgUsed = true;
      names = found;
    }
    const withBuild = withBuildIfNeeded(names);
    buildPrepended = withBuild.length !== names.length;
    selected = withBuild.flatMap((name) => {
      const check = ALL.find((c) => c.name === name);
      return check !== undefined ? [check] : [];
    });
    if (selected.length !== withBuild.length) usage();
  } else if (args.length > 0) {
    usage();
  }
  if (shardName !== undefined) console.log(`spine: shard=${shardName} checks=${selected.map((c) => c.name).join(",")}`);
  else if (checksArgUsed) console.log(`spine: checks=${selected.map((c) => c.name).join(",")}`);
  if (buildPrepended) console.log("spine: prepended build (subset includes dist-reading checks)");
  const ctx = affectedContext();
  if (ctx.base !== undefined) {
    console.log(
      `spine: mode=affected base=${ctx.base} changedFiles=${ctx.changed.length}` +
        (ctx.globalReason ? ` globalChange=${ctx.globalReason} (affected-capable checks fall back to full)` : ""),
    );
  } else {
    console.log(`spine: mode=full${ctx.badBase ? ` unusableAffectedBase=${ctx.badBase}` : " (no SPINE_AFFECTED_BASE)"}`);
  }
  const parsedConcurrency = parseSpineConcurrency(process.env["SPINE_CONCURRENCY"]);
  if (parsedConcurrency.warning !== undefined) console.log(parsedConcurrency.warning);
  const cpuCount = detectedCpuCount();
  // --shard/--checks subsets always run sequentially (SPINE_CONCURRENCY=1
  // semantics): CI gives each shard its own runner, so no check overlaps
  // another inside one machine. The full local run keeps the scheduler.
  const subsetRun = shardName !== undefined || checksArgUsed;
  const effectiveConcurrency = subsetRun ? 1 : parsedConcurrency.concurrency;
  if (subsetRun) console.log("spine: subset run sequential (SPINE_CONCURRENCY=1 semantics)");
  // Short failure report (CIDENSE): printed at the end of the run on both
  // paths, with the full log written beside it for the CI artifact upload.
  const reportIfFailed = (checkOutcomes: readonly CheckOutcome[]) => {
    if (checkOutcomes.every((outcome) => outcome.ok)) return;
    emitReport(checkOutcomes, {
      packages: workspacePackagesOrEmpty(),
      logDir: process.env["CI_LOG_DIR"] ?? join(REPO, ".ci-logs"),
      fullLogLabel: process.env["CI_ARTIFACT_NAME"] ?? join(".ci-logs", "spine.log"),
    });
  };
  if (useParallelScheduler(selected.length, effectiveConcurrency)) {
    console.log(
      `spine: ${describeSpineSchedule(cpuCount, effectiveConcurrency, selected.length)} concurrency=${effectiveConcurrency} (SPINE_CONCURRENCY=1 restores the sequential loop)`,
    );
    const spineStart = Date.now();
    const results = await runScheduledChecks(selected, { concurrency: effectiveConcurrency, cpuCount });
    console.log(formatSummary(results, Date.now() - spineStart));
    reportIfFailed(results);
    // Fall through to a natural exit 0 on success (process.exit can truncate
    // piped stdout); exit 1 only when a check failed. Either way the
    // scheduled run is complete: return instead of falling into the
    // sequential loop below.
    if (exitCodeForResults(results) !== 0) process.exit(1);
    return;
  }
  console.log(`spine: ${describeSpineSchedule(cpuCount, effectiveConcurrency, selected.length)}`);
  const outcomes: CheckOutcome[] = [];
  for (const check of selected) {
    const capture = newCheckCapture();
    const start = Date.now();
    const captured = () =>
      capture.hasTurbo
        ? { turboCached: capture.turboCached, turboTotal: capture.turboTotal, fullOutput: capture.outputs.join("\n") }
        : capture.outputs.length > 0
          ? { fullOutput: capture.outputs.join("\n") }
          : {};
    try {
      await checkCaptureStorage.run(capture, async () => {
        await check.run();
      });
      const outcome: CheckOutcome = { name: check.name, ok: true, durationMs: Date.now() - start, ...captured() };
      outcomes.push(outcome);
      console.log(formatPassLine(outcome));
    } catch (error) {
      const message = String(error);
      const failureOutcome: CheckOutcome = { name: check.name, ok: false, durationMs: Date.now() - start, error: message, ...captured() };
      outcomes.push(failureOutcome);
      // One FAIL line only: the short report at the end carries the detail.
      console.log(`${check.name} FAIL ${(failureOutcome.durationMs / 1000).toFixed(1)}s :: ${message.split("\n")[0] ?? message}`);
    }
  }
  reportIfFailed(outcomes);
  if (outcomes.some((outcome) => !outcome.ok)) process.exit(1);
}

await main();
