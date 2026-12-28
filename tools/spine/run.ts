import { adminUiCheck } from "./checks/admin-ui.js";
import { actorCheck } from "./checks/actor.js";
import { assetsCheck } from "./checks/assets.js";
import { buildCheck } from "./checks/build.js";
import { examReviewCheck } from "./checks/exam-review.js";
import { factoryTableCheck } from "./checks/factory-table.js";
import { licencesCheck } from "./checks/licences.js";
import { pythonCheck } from "./checks/python.js";
import { referencesCheck } from "./checks/references.js";
import { replayCheck } from "./checks/replay.js";
import { siteCheck } from "./checks/site.js";
import { typecheckCheck } from "./checks/typecheck.js";
import { unitCheck } from "./checks/unit.js";
import { affectedContext, type Check } from "./lib.js";
import {
  describeSpineSchedule,
  detectedCpuCount,
  exitCodeForResults,
  formatSummary,
  parseSpineConcurrency,
  runScheduledChecks,
  useParallelScheduler,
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
  factoryTableCheck,
  siteCheck,
  referencesCheck,
  assetsCheck,
];

function usage(): never {
  console.error("usage: spine [--only <name>] [--plant <name>] [--risks]");
  console.error(`checks: ${[...ALL.map((c) => c.name), "mac"].join(", ")}`);
  process.exit(2);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "--risks") {
    for (const check of [...ALL, macCheck]) console.log(`${check.name.padEnd(14)}${check.risk}`);
    return;
  }
  const onlyIndex = args.indexOf("--only");
  const plantIndex = args.indexOf("--plant");
  if (onlyIndex >= 0 && plantIndex >= 0) usage();
  if (plantIndex >= 0) {
    const name = args[plantIndex + 1];
    const check = [...ALL, macCheck].find((c) => c.name === name);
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
  if (onlyIndex >= 0) {
    const name = args[onlyIndex + 1];
    if (name === "mac") {
      selected = [macCheck];
    } else {
      const check = ALL.find((c) => c.name === name);
      if (!name || !check) usage();
      selected = [check];
    }
  } else if (args.length > 0) {
    usage();
  }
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
  if (useParallelScheduler(selected.length, parsedConcurrency.concurrency)) {
    console.log(
      `spine: ${describeSpineSchedule(cpuCount, parsedConcurrency.concurrency, selected.length)} concurrency=${parsedConcurrency.concurrency} (SPINE_CONCURRENCY=1 restores the sequential loop)`,
    );
    const spineStart = Date.now();
    const results = await runScheduledChecks(selected, { concurrency: parsedConcurrency.concurrency, cpuCount });
    console.log(formatSummary(results, Date.now() - spineStart));
    // Fall through to a natural exit 0 on success (process.exit can truncate
    // piped stdout); exit 1 only when a check failed. Either way the
    // scheduled run is complete: return instead of falling into the
    // sequential loop below.
    if (exitCodeForResults(results) !== 0) process.exit(1);
    return;
  }
  console.log(`spine: ${describeSpineSchedule(cpuCount, parsedConcurrency.concurrency, selected.length)}`);
  let failed = 0;
  for (const check of selected) {
    const start = Date.now();
    try {
      await check.run();
      console.log(`${check.name} PASS ${((Date.now() - start) / 1000).toFixed(1)}s`);
    } catch (error) {
      failed += 1;
      console.log(`${check.name} FAIL ${((Date.now() - start) / 1000).toFixed(1)}s :: ${String(error)}`);
    }
  }
  if (failed > 0) process.exit(1);
}

await main();
