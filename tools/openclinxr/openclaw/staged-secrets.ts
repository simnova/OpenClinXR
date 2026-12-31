import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { programPath, runProgram } from "../safety/run-program.js";
import { commitScopedGitEnv } from "./agentic-hook-runner.js";

/**
 * Commit check: the SonarQube CLI looks for keys and tokens in what is being committed.
 *
 * It scans a copy of the staged content. The CLI's own git hook reads the files on disk, so it
 * passes a secret that was staged and then removed from the file but not from the commit.
 * The scan runs on this machine; the CLI needs a sign-in (`sonar auth login`) before it will start.
 * A machine without the CLI or the sign-in still commits, with a notice: the SonarQube Cloud
 * check on the pull request looks for secrets too.
 */

/** The CLI stops a scan after 60 seconds. 50 source files take about 3, which leaves room on a busy machine. */
const FILES_PER_SCAN = 50;
/** The CLI's exit code when it found a secret. */
const SECRETS_FOUND = 51;

export type ScanResult = { status: number; output: string };
export type Verdict = "clean" | "secrets" | "not-signed-in" | "broken";

export function verdictOf(result: ScanResult): Verdict {
  if (result.status === 0) return "clean";
  if (result.status === SECRETS_FOUND) return "secrets";
  return result.output.includes("Not authenticated") ? "not-signed-in" : "broken";
}

function runSonar(files: readonly string[], cwd: string): ScanResult {
  try {
    return { status: 0, output: runProgram("sonar", ["analyze", "secrets", "--", ...files], { cwd, stdio: "pipe" }) };
  } catch (error) {
    const failed = error as { status?: number | null; stdout?: string; stderr?: string };
    return { status: failed.status ?? 1, output: `${failed.stdout ?? ""}${failed.stderr ?? ""}` || String(error) };
  }
}

/** Scan the staged content of the repository at `repo`; stops at the first batch that is not clean. */
export function scanStaged(repo: string, scan: typeof runSonar = runSonar): ScanResult & { files: number } {
  const git = (args: readonly string[], input?: string): string =>
    runProgram("git", args, { cwd: repo, env: commitScopedGitEnv(), ...(input === undefined ? {} : { input }) });
  const files = git(["diff", "--cached", "--name-only", "--diff-filter=ACMRT", "-z"]).split("\0").filter(Boolean);
  if (files.length === 0) return { status: 0, output: "", files: 0 };
  // The git folder, not the system temp folder: the CLI took minutes there once it held 178,000 entries.
  const copy = mkdtempSync(join(git(["rev-parse", "--absolute-git-dir"]).trim(), "openclinxr-staged-"));
  try {
    git(["checkout-index", `--prefix=${copy}/`, "-z", "--stdin"], files.join("\0"));
    for (let start = 0; start < files.length; start += FILES_PER_SCAN) {
      const result = scan(files.slice(start, start + FILES_PER_SCAN), copy);
      if (result.status !== 0) return { ...result, files: files.length };
    }
    return { status: 0, output: "", files: files.length };
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

function main(): number {
  if (programPath("sonar") === undefined) {
    console.warn("staged secrets: NOT SCANNED, the SonarQube CLI is not installed (brew install --cask sonarqube-cli)");
    return 0;
  }
  const result = scanStaged(process.cwd());
  const verdict = verdictOf(result);
  if (verdict === "clean") {
    console.log(`staged secrets: none in ${result.files} file(s)`);
    return 0;
  }
  if (verdict === "not-signed-in") {
    console.warn("staged secrets: NOT SCANNED, the SonarQube CLI is not signed in (sonar auth login)");
    return 0;
  }
  console.error(result.output);
  console.error(
    verdict === "secrets"
      ? "staged secrets: remove the secret from the staged content, and replace it at its provider if it was ever pushed"
      : "staged secrets: the scan did not finish; run the commit again",
  );
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
