/**
 * `pnpm ci:why [pull request number | run id]` — the short CI failure report
 * for the newest failed run (default: the current branch), through `gh`.
 * Prints the report block spine wrote into the step log when it is there;
 * older runs (and failures before spine ran) fall back to parsing the failed
 * log with the same failure extractor. Output is capped at 40 lines, shows
 * "all checks pass" when the newest completed run succeeded, and never
 * prints environment values — only log text GitHub already exposed.
 */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { workspacePackagesOrEmpty } from "./lib.js";
import {
  buildReport,
  extractFailures,
  extractReportBlocks,
  REPORT_MAX_LINES,
  sanitizeLine,
  stripAnsi,
  stripGhLogPrefix,
  type CheckOutcome,
  type PackageRef,
} from "./report.js";

export type CiRun = {
  databaseId: number;
  conclusion?: string;
  status?: string;
  headBranch?: string;
  headSha?: string;
  workflowName?: string;
  createdAt?: string;
  event?: string;
};

const RUN_FIELDS = "databaseId,conclusion,status,headBranch,headSha,workflowName,createdAt,event";

function gh(args: string[]): string {
  return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function ghJson<T>(args: string[]): T {
  return JSON.parse(gh(args)) as T;
}

/** Newest completed run first; `runs` arrive newest-first from `gh run list`. */
export function pickRun(runs: readonly CiRun[], opts: { headSha?: string } = {}): CiRun | undefined {
  const completed = runs.filter((run) => run.status === "completed" || typeof run.conclusion === "string");
  if (opts.headSha !== undefined) {
    const atSha = completed.find((run) => run.headSha === opts.headSha);
    if (atSha !== undefined) return atSha;
  }
  return completed[0];
}

function isPassed(run: CiRun): boolean {
  return run.conclusion === "success";
}

/** Failed `name FAIL ...` check lines in a log, for the no-report fallback. */
export function failedCheckLines(logText: string): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const raw of stripAnsi(logText).split("\n")) {
    const line = stripGhLogPrefix(raw).trim();
    const match = /^([\w-]+) FAIL \d+\.\ds :: (.*)$/.exec(line);
    if (match?.[1] === undefined || seen.has(match[1])) continue;
    seen.add(match[1]);
    lines.push(sanitizeLine(`${match[1]} FAIL :: ${match[2] ?? ""}`, 200));
  }
  return lines;
}

/**
 * The text `pnpm ci:why` prints for one run: its marked report block(s) when
 * spine wrote them, else recognised failures parsed from the failed log,
 * else the failed checks named plus the log's last lines. Always <= 40 lines.
 */
export function formatRunReport(run: CiRun, logText: string, packages: readonly PackageRef[] = []): string[] {
  const header = sanitizeLine(
    `run ${run.databaseId} ${run.conclusion ?? run.status ?? "unknown"}${run.headBranch !== undefined ? ` branch ${run.headBranch}` : ""}${run.headSha !== undefined ? ` sha ${run.headSha.slice(0, 10)}` : ""}`,
    200,
  );
  const blocks = extractReportBlocks(logText);
  if (blocks.length > 0) {
    const body = blocks.flat();
    const truncated = body.length > REPORT_MAX_LINES - 1;
    const kept = body.slice(0, truncated ? REPORT_MAX_LINES - 2 : REPORT_MAX_LINES - 1);
    return [header, ...kept.map((line) => sanitizeLine(line)), ...(truncated ? [sanitizeLine(`… and ${body.length - kept.length} more report line(s)`)] : [])].slice(0, REPORT_MAX_LINES);
  }

  const failures = extractFailures("ci", logText, packages).filter((failure) => failure.detail !== "check failed");
  if (failures.length > 0) {
    const outcome: CheckOutcome = { name: "ci", ok: false, durationMs: 0, error: logText };
    const report = buildReport([outcome], { packages, fullLogLabel: `gh run view ${run.databaseId} --log-failed`, maxLines: REPORT_MAX_LINES });
    return [header, ...report.lines].slice(0, REPORT_MAX_LINES);
  }

  const checks = failedCheckLines(logText);
  const tail = stripAnsi(logText)
    .split("\n")
    .map((line) => stripGhLogPrefix(line).trim())
    .filter((line) => line.length > 0)
    .slice(-30)
    .map((line) => sanitizeLine(line));
  const timedOut = /job timed out|timed out after \d+ms|Job timed out/i.test(logText) && run.conclusion === "failure";
  const lines = [
    header,
    sanitizeLine(
      `no short report in this run's log (${run.conclusion ?? "not completed"}${timedOut ? ", timed out" : ""}); failed checks: ${checks.length > 0 ? checks.map((line) => line.split(" ")[0]).join(", ") : "none recognised"}`,
      220,
    ),
    ...checks,
    "last log lines:",
    ...tail,
  ];
  return lines.slice(0, REPORT_MAX_LINES);
}

function currentBranchAndSha(): { branch: string; sha: string } {
  let branch = "";
  let sha = "";
  try {
    branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    branch = "";
  }
  try {
    sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    sha = "";
  }
  return { branch: branch === "HEAD" ? "" : branch, sha };
}

function runsForBranch(branch: string): CiRun[] {
  return ghJson<CiRun[]>(["run", "list", "--branch", branch, "--limit", "30", "--json", RUN_FIELDS]);
}

function resolveRun(arg: string | undefined): { run: CiRun | undefined; note?: string } {
  if (arg !== undefined && /^\d+$/.test(arg)) {
    try {
      return { run: ghJson<CiRun>(["run", "view", arg, "--json", RUN_FIELDS]) };
    } catch {
      // Not a run id: treat it as a pull request number.
      const pr = ghJson<{ headRefName: string; headRefOid: string }>(["pr", "view", arg, "--json", "headRefName,headRefOid"]);
      const runs = runsForBranch(pr.headRefName);
      return { run: pickRun(runs, { headSha: pr.headRefOid }) };
    }
  }
  const { branch, sha } = currentBranchAndSha();
  if (branch.length === 0) {
    const runs = ghJson<CiRun[]>(["run", "list", "--limit", "50", "--json", RUN_FIELDS]);
    return { run: pickRun(runs.filter((run) => run.headSha === sha)) };
  }
  const runs = runsForBranch(branch);
  const picked = pickRun(runs, sha.length > 0 ? { headSha: sha } : {});
  return { run: picked ?? pickRun(runs), note: branch };
}

export function main(argv: string[]): number {
  const arg = argv[0];
  let resolved: { run: CiRun | undefined; note?: string };
  try {
    resolved = resolveRun(arg);
  } catch (error) {
    const first = stripAnsi(String(error)).split("\n").find((line) => line.trim().length > 0) ?? "unknown gh error";
    console.error(`ci:why: could not resolve a CI run through gh (${sanitizeLine(first, 200)})`);
    return 1;
  }
  const { run, note } = resolved;
  if (run === undefined) {
    console.log(arg !== undefined ? `no completed CI run found for ${/^\d+$/.test(arg) ? `that number` : arg}` : `no completed CI run found for branch ${note ?? "HEAD"}`);
    return 0;
  }
  if (isPassed(run)) {
    console.log(`all checks pass (run ${run.databaseId}${run.headBranch !== undefined ? `, branch ${run.headBranch}` : ""})`);
    return 0;
  }
  let logText = "";
  try {
    logText = gh(["run", "view", String(run.databaseId), "--log-failed"]);
  } catch {
    try {
      logText = gh(["run", "view", String(run.databaseId), "--log"]);
    } catch {
      logText = "";
    }
  }
  const lines = formatRunReport(run, logText, workspacePackagesOrEmpty());
  for (const line of lines) console.log(line);
  if (logText.length === 0) console.log("ci:why: the run log is unavailable through gh (expired or not yet attachable)");
  return 0;
}

const invokedAsScript =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedAsScript) {
  process.exit(main(process.argv.slice(2)));
}
