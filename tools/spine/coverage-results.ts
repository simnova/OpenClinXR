import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { fail, REPO, runCmd, tailOf } from "./lib.js";

/**
 * Kept coverage reports, one file per package, so an unchanged package is not measured again.
 * A report is kept under Turbo's own fingerprint of the package's `test:unit` task. That covers the
 * package, every workspace package it depends on, the outside files its turbo.json names, and the
 * lockfile entries it uses: the same fingerprint that decides whether CI runs its unit tests.
 */
export const COVERAGE_RESULTS_DIR = ".ci-coverage-results";

type DryRun = { tasks?: readonly { task?: string; directory?: string; hash?: string }[] };

/** Package folder -> fingerprint of its unit tests, from `turbo run test:unit --dry=json`. */
export function unitTestFingerprints(dryRun: string): Map<string, string> {
  const { tasks = [] } = JSON.parse(dryRun.slice(dryRun.indexOf("{"))) as DryRun;
  const found = new Map<string, string>();
  for (const { task, directory, hash } of tasks) {
    if (task === "test:unit" && directory !== undefined && hash !== undefined) found.set(directory, hash);
  }
  return found;
}

export async function readUnitTestFingerprints(): Promise<Map<string, string>> {
  const dryRun = await runCmd("pnpm", ["exec", "turbo", "run", "test:unit", "--dry=json"], {
    timeoutMs: 300_000,
    env: { TURBO_TELEMETRY_DISABLED: "1", DO_NOT_TRACK: "1" },
  });
  if (dryRun.code !== 0) fail(`coverage results: turbo --dry=json exited ${dryRun.code}\n${tailOf(dryRun.output, 20)}`);
  return unitTestFingerprints(dryRun.output);
}

/** File name of one package's report. `recipe` is everything about the measuring that Turbo does not see. */
export function coverageResultName(dir: string, fingerprint: string, recipe: readonly string[]): string {
  const key = createHash("sha256").update(JSON.stringify([dir, fingerprint, recipe])).digest("hex").slice(0, 32);
  return `${dir.replaceAll("/", "__")}.${key}.info`;
}

export function readCoverageResult(name: string, folder = join(REPO, COVERAGE_RESULTS_DIR)): string | undefined {
  try {
    return readFileSync(join(folder, name), "utf8");
  } catch {
    return undefined;
  }
}

/** Written beside its final name and then renamed, so a stopped run never leaves half a report. */
export function keepCoverageResult(name: string, lcov: string, folder = join(REPO, COVERAGE_RESULTS_DIR)): void {
  mkdirSync(folder, { recursive: true });
  const unfinished = join(folder, `${name}.${process.pid}.part`);
  writeFileSync(unfinished, lcov);
  renameSync(unfinished, join(folder, name));
}

/** After a full run: drops every report the run did not use, so the folder holds one per package. */
export function dropOtherCoverageResults(used: ReadonlySet<string>, folder = join(REPO, COVERAGE_RESULTS_DIR)): void {
  for (const name of readdirSync(folder)) if (!used.has(name)) rmSync(join(folder, name), { force: true });
}

/** Two packages at a time, each with half the processors, unless the machine's owner set a limit. */
export const PACKAGES_AT_ONCE = 2;
export function coverageWorkers(processors = cpus().length, limit = process.env["CELLIX_VITEST_MAX_WORKERS"]): string {
  return limit || String(Math.max(1, Math.floor(processors / PACKAGES_AT_ONCE)));
}

/** Runs `work` for every item, `atOnce` at a time, and returns the results in the items' order. */
export async function inPool<Item, Result>(items: readonly Item[], atOnce: number, work: (item: Item) => Promise<Result>): Promise<Result[]> {
  const results: Result[] = [];
  const waiting = [...items.entries()];
  const worker = async () => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) results[next[0]] = await work(next[1]);
  };
  await Promise.all(Array.from({ length: atOnce }, worker));
  return results;
}
