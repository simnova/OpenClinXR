/**
 * `pnpm ci:why [pull request number | run id]` — the short CI failure report
 * for the newest commit with runs (default: the current branch), through `gh`.
 * Prints the report block spine wrote into the step log when it is there;
 * older runs (and failures before spine ran) fall back to parsing the failed
 * log with the same failure extractor. Output is capped at 40 lines, shows
 * "all checks pass" only when every workflow on the commit succeeded, and never
 * prints environment values — only log text GitHub already exposed.
 */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { workspacePackagesOrEmpty } from "./lib.js";
import {
  buildReport,
  type CheckOutcome,
  extractFailures,
  extractReportBlocks,
  type PackageRef,
  REPORT_MAX_LINES,
  sanitizeLine,
  stripAnsi,
  stripGhLogPrefix,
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
  return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

function ghJson<T>(args: string[]): T {
  return JSON.parse(gh(args)) as T;
}

export type Verdict = { state: "failed" | "running" | "passed"; run: CiRun; names: string[] };

const HARMLESS = new Set(["success", "skipped", "neutral"]);

/**
 * One verdict for a commit, from the newest run of every workflow on it:
 * one failed workflow is a failure, whatever the others say, and nothing
 * passes while a workflow still runs. The commit is `headSha` when it has
 * runs, else the one of the newest run (`runs` arrive newest first).
 */
export function judgeRuns(runs: readonly CiRun[], opts: { headSha?: string } = {}): Verdict | undefined {
  const sha = runs.some((run) => run.headSha === opts.headSha) ? opts.headSha : runs[0]?.headSha;
  const newest = new Map<string, CiRun>();
  for (const run of runs) {
    const name = run.workflowName ?? "";
    if (run.headSha === sha && !newest.has(name)) newest.set(name, run);
  }
  const all = [...newest.values()];
  const verdict = (state: Verdict["state"], of: CiRun[]): Verdict | undefined => {
    const run = of.find((candidate) => candidate.workflowName === "CI") ?? of[0];
    return run === undefined ? undefined : { state, run, names: of.map((candidate) => candidate.workflowName ?? String(candidate.databaseId)) };
  };
  const done = all.filter((run) => run.status === "completed");
  return verdict("failed", done.filter((run) => !HARMLESS.has(run.conclusion ?? "")))
    ?? verdict("running", all.filter((run) => run.status !== "completed"))
    ?? verdict("passed", done);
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

function resolveVerdict(arg: string | undefined): { verdict: Verdict | undefined; subject: string } {
  if (arg !== undefined) {
    if (!/^\d+$/.test(arg)) throw new Error(`expected a pull request number or a run id, got ${arg}`);
    let run: CiRun | undefined;
    try {
      run = ghJson<CiRun>(["run", "view", arg, "--json", RUN_FIELDS]);
    } catch {
      // Not a run id: a pull request number.
    }
    if (run !== undefined) return { verdict: judgeRuns([run]), subject: `run ${arg}` };
    const pr = ghJson<{ headRefName: string; headRefOid: string }>(["pr", "view", arg, "--json", "headRefName,headRefOid"]);
    return { verdict: judgeRuns(runsForBranch(pr.headRefName), { headSha: pr.headRefOid }), subject: `pull request ${arg}` };
  }
  const { branch, sha } = currentBranchAndSha();
  const runs = branch.length > 0 ? runsForBranch(branch) : ghJson<CiRun[]>(["run", "list", "--commit", sha, "--limit", "30", "--json", RUN_FIELDS]);
  return { verdict: judgeRuns(runs, { headSha: sha }), subject: branch.length > 0 ? `branch ${branch}` : `commit ${sha.slice(0, 10)}` };
}

export function main(argv: string[]): number {
  let resolved: ReturnType<typeof resolveVerdict>;
  try {
    resolved = resolveVerdict(argv[0]);
  } catch (error) {
    const first = stripAnsi(String(error)).split("\n").find((line) => line.trim().length > 0) ?? "unknown gh error";
    console.error(`ci:why: could not resolve a CI run through gh (${sanitizeLine(first, 200)})`);
    return 1;
  }
  const { verdict, subject } = resolved;
  if (verdict === undefined) {
    console.log(`no CI run found for ${subject}`);
    return 0;
  }
  const { run, state, names } = verdict;
  const at = `${subject}, commit ${(run.headSha ?? "unknown").slice(0, 10)}`;
  if (state !== "failed") {
    console.log(state === "passed" ? `all checks pass (${at}: ${names.join(", ")})` : `nothing failed so far; still running: ${names.join(", ")} (${at})`);
    return 0;
  }
  if (names.length > 1) console.log(`failed workflows: ${names.join(", ")}; showing ${run.workflowName ?? run.databaseId}`);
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
