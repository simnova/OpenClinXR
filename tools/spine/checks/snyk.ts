import { spawn } from "node:child_process";
import { accessSync, constants, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import {
  affectedContext,
  type Check,
  fail,
  isCodeLikeFile,
  logMode,
  REPO,
  runCmd,
  tailOf,
  tmpDir,
} from "../lib.js";

/**
 * Snyk at HIGH, moved here from the workflow so a pre-push affected run covers
 * it: open-source (`snyk test --all-projects`) and code (`snyk code test`) run
 * side by side. Open-source findings at or above the threshold fail with no
 * ignore list. Code findings must each match a reviewed row in
 * snyk-reviewed.json (rule, file, the finding's stable fingerprint, and one
 * sentence saying why it is safe); an unreviewed finding fails, and a row that
 * no longer matches any finding fails too. The threshold is one constant, so
 * lowering it to medium later is a one-line change.
 */
export const SNYK_ORG = "1bba1810-90d1-4e80-9b9b-d92f47a79060";
export const SNYK_SEVERITY_THRESHOLD = "high";
const REVIEWED_FILE = join(REPO, "tools/spine/checks/snyk-reviewed.json");
const SCAN_TIMEOUT_MS = 900_000;

/** Plain text order, the same on every machine. */
function byText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * The full path of a command, searching absolute PATH folders only: a relative
 * entry such as "." could run a file from the checkout under the scanner's name.
 */
export function commandPath(name: string, path: string): string | undefined {
  for (const dir of path.split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch {
      // Not in this folder.
    }
  }
  return undefined;
}

function snykPath(): string {
  return commandPath("snyk", process.env["PATH"] ?? "") ?? fail("snyk: the snyk command is not in an absolute PATH folder");
}

export type CodeFinding = {
  ruleId: string;
  file: string;
  line: number | undefined;
  message: string;
  fingerprint: string;
};

export type ReviewedFinding = {
  ruleId: string;
  file: string;
  fingerprint: string;
  reason: string;
};

export type OssFinding = {
  id: string;
  severity: string;
  packageName: string;
  version: string;
};

function parseJsonOrFail(raw: string, exitCode: number, what: string): unknown {
  if (raw.trim().length === 0) fail(`${what} produced no JSON output (exit ${exitCode}); refusing to read a scanner error as clean`);
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    fail(`${what} JSON is malformed (exit ${exitCode}); refusing to read a scanner error as clean`);
  }
}

function assertScannerExit(exitCode: number, what: string): void {
  // Snyk exits 1 when findings exist; 2/3 are errors and must fail, never read as clean.
  if (exitCode !== 0 && exitCode !== 1) fail(`${what} exited ${exitCode} (scanner error, not a clean result)`);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function fingerprintOf(result: Record<string, unknown>): string {
  // Snyk's SARIF carries a `fingerprints` object: "0" is the stable per-finding
  // hash (identical when the scanner emits one finding twice), while "identity"
  // and "snyk/asset/finding/v1" are per-run ids. Prefer, in order, a code-finding
  // hash, fingerprints["0"], a primary-location line hash, then any other stable key.
  const partial = asRecord(result["partialFingerprints"]) ?? {};
  const fingerprints = asRecord(result["fingerprints"]) ?? {};
  const str = (rec: Record<string, unknown>, key: string) =>
    typeof rec[key] === "string" && (rec[key] as string).length > 0 ? (rec[key] as string) : undefined;
  const partialKeys = Object.keys(partial).sort(byText);
  const candidates = [
    partialKeys.filter((key) => key.includes("codeFindingHash")).map((key) => str(partial, key)),
    [str(fingerprints, "0")],
    partialKeys.filter((key) => key.includes("primaryLocationLineHash")).map((key) => str(partial, key)),
    partialKeys.map((key) => str(partial, key)),
    Object.keys(fingerprints)
      .filter((key) => key !== "identity" && key !== "snyk/asset/finding/v1")
      .sort(byText)
      .map((key) => str(fingerprints, key)),
  ];
  for (const group of candidates) {
    for (const value of group) if (value !== undefined) return value;
  }
  return "";
}

/** Parse `snyk code test --json` (SARIF) into findings. Scanner errors and empty/malformed JSON fail. */
export function parseCodeFindings(raw: string, exitCode: number): CodeFinding[] {
  assertScannerExit(exitCode, "snyk code test");
  const doc = parseJsonOrFail(raw, exitCode, "snyk code test");
  const runs = asRecord(doc)?.["runs"];
  if (!Array.isArray(runs)) fail("snyk code test JSON has no SARIF runs array; refusing to guess its shape");
  const findings: CodeFinding[] = [];
  for (const run of runs) {
    const results = asRecord(run)?.["results"];
    if (!Array.isArray(results)) continue;
    for (const entry of results) {
      const result = asRecord(entry);
      if (result === undefined) continue;
      const ruleId =
        (typeof result["ruleId"] === "string" ? result["ruleId"] : undefined) ??
        (typeof asRecord(result["rule"])?.["id"] === "string" ? (asRecord(result["rule"])?.["id"] as string) : "");
      const locations = Array.isArray(result["locations"]) ? result["locations"] : [];
      const physical = asRecord(asRecord(locations[0])?.["physicalLocation"]);
      const uri = asRecord(physical?.["artifactLocation"])?.["uri"];
      const region = asRecord(physical?.["region"]);
      const message = asRecord(result["message"]);
      findings.push({
        ruleId,
        file: typeof uri === "string" ? uri.replace(/^\.\//, "") : "",
        line: typeof region?.["startLine"] === "number" ? (region["startLine"] as number) : undefined,
        message: typeof message?.["text"] === "string" ? (message["text"] as string) : "",
        fingerprint: fingerprintOf(result),
      });
    }
  }
  return findings;
}

const AT_OR_ABOVE_THRESHOLD = new Set(["high", "critical"]);

/** Parse `snyk test --all-projects --json`; only findings at or above the threshold are returned. */
export function parseOssFindings(raw: string, exitCode: number): OssFinding[] {
  assertScannerExit(exitCode, "snyk test --all-projects");
  const doc = parseJsonOrFail(raw, exitCode, "snyk test --all-projects");
  const projects: unknown[] = Array.isArray(doc) ? doc : [doc];
  const seen = new Set<string>();
  const findings: OssFinding[] = [];
  for (const project of projects) {
    const vulnerabilities = asRecord(project)?.["vulnerabilities"];
    if (!Array.isArray(vulnerabilities)) continue;
    for (const entry of vulnerabilities) {
      const vuln = asRecord(entry);
      if (vuln === undefined) continue;
      const severity = typeof vuln["severity"] === "string" ? (vuln["severity"] as string).toLowerCase() : "";
      if (!AT_OR_ABOVE_THRESHOLD.has(severity)) continue;
      const finding: OssFinding = {
        id: typeof vuln["id"] === "string" ? (vuln["id"] as string) : "",
        severity,
        packageName: typeof vuln["packageName"] === "string" ? (vuln["packageName"] as string) : "",
        version: typeof vuln["version"] === "string" ? (vuln["version"] as string) : "",
      };
      const key = `${finding.id}\0${finding.packageName}\0${finding.version}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push(finding);
    }
  }
  return findings;
}

function findingKey(ruleId: string, file: string, fingerprint: string): string {
  return `${ruleId}\0${file.replace(/^\.\//, "")}\0${fingerprint}`;
}

/**
 * Compare code findings with the reviewed list. A finding matches a row by
 * rule, file and stable fingerprint (never line number). Rows without a rule,
 * file, fingerprint or reason are problems and cover nothing; duplicate rows
 * for one finding are problems. A valid row matching no finding is stale.
 */
export function compareReviewed(
  findings: readonly CodeFinding[],
  reviewed: readonly ReviewedFinding[],
): { unreviewed: CodeFinding[]; stale: ReviewedFinding[]; problems: string[] } {
  const problems: string[] = [];
  const validKeys = new Map<string, ReviewedFinding>();
  for (const row of reviewed) {
    const label = `${row.ruleId || "?"} ${row.file || "?"} ${row.fingerprint || "(no fingerprint)"}`;
    let valid = true;
    if (row.ruleId.trim().length === 0) {
      problems.push(`reviewed row ${label} has no rule id`);
      valid = false;
    }
    if (row.file.trim().length === 0) {
      problems.push(`reviewed row ${label} has no file`);
      valid = false;
    }
    if (row.fingerprint.trim().length === 0) {
      problems.push(`reviewed row ${label} has no fingerprint`);
      valid = false;
    }
    if (row.reason.trim().length === 0) {
      problems.push(`reviewed row ${label} has no reason; write one sentence saying why the finding is safe, or remove the row`);
      valid = false;
    }
    if (!valid) continue;
    const key = findingKey(row.ruleId, row.file, row.fingerprint);
    if (validKeys.has(key)) {
      problems.push(`duplicate reviewed row for ${label}; keep one row per finding`);
      continue;
    }
    validKeys.set(key, row);
  }
  const findingKeys = new Set<string>();
  const unreviewed: CodeFinding[] = [];
  for (const finding of findings) {
    const key = findingKey(finding.ruleId, finding.file, finding.fingerprint);
    findingKeys.add(key);
    if (!validKeys.has(key)) unreviewed.push(finding);
  }
  const stale = [...validKeys.entries()].filter(([key]) => !findingKeys.has(key)).map(([, row]) => row);
  return { unreviewed, stale, problems };
}

export function formatUnreviewed(finding: CodeFinding): string {
  const where = finding.line !== undefined ? `${finding.file}:${finding.line}` : finding.file;
  const fingerprint = finding.fingerprint.length > 0 ? finding.fingerprint : "(no fingerprint in scanner output)";
  return `${finding.ruleId} ${where} ${finding.message} [fingerprint ${fingerprint}]`;
}

/** Parse snyk-reviewed.json: an array of rows, or an object with a findings array. */
export function parseReviewedJson(raw: string): ReviewedFinding[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    fail("snyk-reviewed.json is malformed JSON; fix or replace it before the snyk check can judge findings");
  }
  const rows = Array.isArray(parsed) ? parsed : asRecord(parsed)?.["findings"];
  if (!Array.isArray(rows)) fail("snyk-reviewed.json must be an array of reviewed rows (or an object with a findings array)");
  return rows.map((entry) => {
    const rec = asRecord(entry) ?? {};
    const str = (key: string) => (typeof rec[key] === "string" ? (rec[key] as string) : "");
    return {
      ruleId: str("ruleId") || str("rule"),
      file: str("file"),
      fingerprint: str("fingerprint"),
      reason: str("reason"),
    };
  });
}

export function loadReviewed(): ReviewedFinding[] {
  return parseReviewedJson(readFileSync(REVIEWED_FILE, "utf8"));
}

export type SnykAvailabilityInput = { cliAvailable: boolean; loggedIn: boolean; isCI: boolean };
export type SnykAvailabilityDecision = { action: "run" } | { action: "skip"; line: string } | { action: "fail"; message: string };

/** Missing CLI or login fails in CI and skips (one SKIPPED line, never PASS) locally. */
export function snykAvailabilityDecision(input: SnykAvailabilityInput): SnykAvailabilityDecision {
  if (input.cliAvailable && input.loggedIn) return { action: "run" };
  if (!input.cliAvailable) {
    return input.isCI
      ? {
          action: "fail",
          message:
            "snyk: the Snyk CLI is not available in CI; install it in the workflow (the pinned snyk/actions/setup step) before the snyk spine check runs",
        }
      : {
          action: "skip",
          line: "snyk SKIPPED: Snyk CLI not found locally; install the Snyk CLI and run `snyk auth`, then re-run `pnpm spine --only snyk` (a skip is never a PASS)",
        };
  }
  return input.isCI
    ? {
        action: "fail",
        message:
          "snyk: not logged in to Snyk in CI (SNYK_TOKEN is missing or invalid); set the repository secret SNYK_TOKEN so the snyk spine check can run",
      }
    : {
        action: "skip",
        line: "snyk SKIPPED: not logged in to Snyk locally; run `snyk auth`, then re-run `pnpm spine --only snyk` (a skip is never a PASS)",
      };
}

/** The monitor snapshot runs only when the workflow sets SNYK_MONITOR=true (pushes to main). */
export function snykMonitorEnabled(envValue: string | undefined): boolean {
  return envValue === "true";
}

/** Whether a changed file is a snyk input: code, or a package manifest/lockfile. */
export function isSnykInput(file: string): boolean {
  const base = file.slice(file.lastIndexOf("/") + 1);
  if (base === "package.json" || base === "pnpm-lock.yaml" || base === "pnpm-workspace.yaml") return true;
  if (file.endsWith(".py")) return true;
  return isCodeLikeFile(file);
}

type ScanRun = { code: number; stdout: string; stderr: string };

function killTree(pid: number | undefined): void {
  if (process.platform === "win32" || pid === undefined || pid === process.pid) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone; the close handler settles the promise.
    }
  }
}

/** Capture stdout separately from stderr, so scanner progress cannot corrupt the JSON. */
function captureScan(args: string[]): Promise<ScanRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(snykPath(), args, {
      cwd: REPO,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let stdout = "";
    let stderr = "";
    const keep = (target: "stdout" | "stderr") => (chunk: Buffer) => {
      const text = chunk.toString();
      if (target === "stdout") stdout = (stdout + text).slice(-20_000_000);
      else stderr = (stderr + text).slice(-200_000);
    };
    child.stdout?.on("data", keep("stdout"));
    child.stderr?.on("data", keep("stderr"));
    let settled = false;
    const timer = setTimeout(() => {
      killTree(child.pid);
      if (!settled) {
        settled = true;
        reject(new Error(`timed out after ${SCAN_TIMEOUT_MS}ms: snyk ${args.join(" ")}\n${stderr.slice(-2000)}`));
      }
    }, SCAN_TIMEOUT_MS);
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

async function cliAvailable(): Promise<boolean> {
  try {
    const probe = await runCmd(snykPath(), ["--version"], { timeoutMs: 30_000 });
    return probe.code === 0;
  } catch {
    return false;
  }
}

async function loggedIn(): Promise<boolean> {
  if ((process.env["SNYK_TOKEN"] ?? "").trim().length > 0) return true;
  try {
    const probe = await runCmd(snykPath(), ["whoami"], { timeoutMs: 60_000 });
    return probe.code === 0;
  } catch {
    return false;
  }
}

export const snykCheck: Check = {
  name: "snyk",
  risk: "A high-severity dependency vulnerability or unsafe code pattern ships unreviewed.",
  run: async () => {
    const ctx = affectedContext();
    if (ctx.base !== undefined && ctx.globalReason === undefined) {
      const relevant = ctx.changed.filter(isSnykInput);
      if (relevant.length === 0) {
        logMode("snyk", "skipped", `base=${ctx.base} changed=${ctx.changed.length} no code or package manifests changed`);
        return;
      }
      logMode("snyk", "affected", `base=${ctx.base} code/manifest change (${relevant.slice(0, 3).join(", ")})`);
    } else {
      logMode(
        "snyk",
        "full",
        ctx.base !== undefined
          ? `base=${ctx.base} global change ${ctx.globalReason}`
          : ctx.badBase
            ? `unusable affected base ${ctx.badBase}`
            : "no affected base",
      );
    }
    const decision = snykAvailabilityDecision({
      cliAvailable: await cliAvailable(),
      loggedIn: await loggedIn(),
      isCI: Boolean(process.env["CI"]),
    });
    if (decision.action === "skip") {
      console.log(decision.line);
      return;
    }
    if (decision.action === "fail") fail(decision.message);

    const common = [`--org=${SNYK_ORG}`, `--severity-threshold=${SNYK_SEVERITY_THRESHOLD}`, "--json"];
    const [oss, code] = await Promise.all([
      captureScan(["test", "--all-projects", ...common]),
      captureScan(["code", "test", ...common]),
    ]);
    if (oss.stderr.trim().length > 0) console.log(tailOf(oss.stderr, 5));
    if (code.stderr.trim().length > 0) console.log(tailOf(code.stderr, 5));

    const problems: string[] = [];
    let ossFindings: OssFinding[] = [];
    let codeFindings: CodeFinding[] = [];
    try {
      ossFindings = parseOssFindings(oss.stdout, oss.code);
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
    try {
      codeFindings = parseCodeFindings(code.stdout, code.code);
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }

    // Monitor snapshot (main pushes only, via SNYK_MONITOR): refreshes the Snyk
    // project listing and must never fail this check.
    if (problems.length === 0 && snykMonitorEnabled(process.env["SNYK_MONITOR"])) {
      const monitor = await captureScan(["monitor", "--all-projects", `--org=${SNYK_ORG}`, `--project-name-prefix=simnova/OpenClinXR`]);
      if (monitor.code !== 0) {
        console.log(`snyk: monitor snapshot exited ${monitor.code} (not failing the check)\n${tailOf(monitor.stderr || monitor.stdout, 10)}`);
      } else {
        console.log("snyk: monitor snapshot refreshed");
      }
    }

    for (const finding of ossFindings) {
      problems.push(`snyk open source ${finding.severity} ${finding.id} ${finding.packageName}@${finding.version} (no ignore list for open source findings)`);
    }

    let reviewedCount = 0;
    if (problems.length === 0) {
      const reviewed = loadReviewed();
      reviewedCount = reviewed.length;
      const comparison = compareReviewed(codeFindings, reviewed);
      for (const problem of comparison.problems) problems.push(`snyk reviewed list: ${problem}`);
      for (const finding of comparison.unreviewed) {
        problems.push(`snyk code finding is not on the reviewed list: ${formatUnreviewed(finding)}`);
      }
      for (const row of comparison.stale) {
        problems.push(`snyk reviewed list: stale row matches no finding (remove this row): ${row.ruleId} ${row.file} ${row.fingerprint}`);
      }
    }

    if (problems.length > 0) fail(`snyk: ${problems.length} problem(s) at --severity-threshold=${SNYK_SEVERITY_THRESHOLD}:\n${problems.join("\n")}`);
    console.log(
      `snyk: open source high+ findings=0 code findings=${codeFindings.length} reviewed rows=${reviewedCount} threshold=${SNYK_SEVERITY_THRESHOLD}`,
    );
  },
  plant: async () => {
    const dir = tmpDir("spine-snyk-plant-");
    try {
      // (1) Recorded small samples: a reviewed finding matches by fingerprint, not line.
      const reviewedRow: ReviewedFinding = {
        ruleId: "javascript/PT",
        file: "src/server.ts",
        fingerprint: "fp-plant-1",
        reason: "Contained by the path helper before the read.",
      };
      const sarif = (line: number, fingerprint: string) =>
        JSON.stringify({
          runs: [
            {
              results: [
                {
                  ruleId: "javascript/PT",
                  level: "error",
                  message: { text: "Path traversal" },
                  locations: [{ physicalLocation: { artifactLocation: { uri: "src/server.ts" }, region: { startLine: line } } }],
                  fingerprints: { "0": fingerprint, identity: "per-run-id-not-used" },
                },
              ],
            },
          ],
        });
      const finding = parseCodeFindings(sarif(42, "fp-plant-1"), 1);
      if (finding.length !== 1 || finding[0]?.line !== 42) fail("snyk plant: SARIF sample did not parse to one finding at the sampled line");
      const moved = parseCodeFindings(sarif(99, "fp-plant-1"), 1);
      const matched = compareReviewed(moved, [reviewedRow]);
      if (matched.unreviewed.length !== 0 || matched.stale.length !== 0 || matched.problems.length !== 0) {
        fail("snyk plant: a reviewed finding at a new line no longer matched by fingerprint");
      }
      // A reviewed-shaped file round-trips through the reviewed-list parser.
      writeFileSync(join(dir, "reviewed.json"), JSON.stringify([{ rule: "javascript/PT", file: "src/server.ts", fingerprint: "fp-plant-1", reason: reviewedRow.reason }]));
      const roundTrip = parseReviewedJson(readFileSync(join(dir, "reviewed.json"), "utf8"));
      if (roundTrip[0]?.ruleId !== "javascript/PT") fail("snyk plant: reviewed list parser lost the rule id");

      // (2) A new finding is unreviewed and formats with rule, file, line and message.
      const newFinding = parseCodeFindings(sarif(7, "fp-new"), 1)[0] as CodeFinding;
      const unreviewed = compareReviewed([newFinding], [reviewedRow]);
      if (unreviewed.unreviewed.length !== 1) fail("snyk plant: a new finding was not reported unreviewed");
      const formatted = formatUnreviewed(newFinding);
      if (!formatted.includes("javascript/PT") || !formatted.includes("src/server.ts:7") || !formatted.includes("Path traversal")) {
        fail(`snyk plant: unreviewed format lost rule/file/line/message: ${formatted}`);
      }

      // (3) A stale row matches no finding.
      const staleOnly = compareReviewed([], [reviewedRow]);
      if (staleOnly.stale.length !== 1) fail("snyk plant: a stale reviewed row was not reported");

      // (4) A row without a reason is a problem and covers nothing.
      const noReason = compareReviewed(finding, [{ ...reviewedRow, reason: " " }]);
      if (noReason.problems.length === 0 || noReason.unreviewed.length !== 1) fail("snyk plant: a reviewed row without a reason still covered its finding");

      // (5) Scanner errors fail: error exits, empty output, malformed JSON.
      for (const [raw, code, what] of [
        [sarif(1, "fp"), 2, "code scanner error exit"],
        ["", 1, "empty code JSON"],
        ["{broken", 1, "malformed code JSON"],
        ["", 0, "blank code JSON with a clean exit"],
      ] as const) {
        let caught = false;
        try {
          parseCodeFindings(raw, code);
        } catch {
          caught = true;
        }
        if (!caught) fail(`snyk plant: ${what} was accepted as clean`);
      }
      for (const [raw, code, what] of [
        ["", 3, "oss scanner error exit"],
        ["", 0, "empty oss JSON"],
        ["{broken", 1, "malformed oss JSON"],
      ] as const) {
        let caught = false;
        try {
          parseOssFindings(raw, code);
        } catch {
          caught = true;
        }
        if (!caught) fail(`snyk plant: ${what} was accepted as clean`);
      }

      // (6) Open-source parsing keeps only high/critical and de-duplicates repeats.
      const oss = parseOssFindings(
        JSON.stringify([
          {
            vulnerabilities: [
              { id: "SNYK-1", severity: "high", packageName: "pkg-a", version: "1.0.0" },
              { id: "SNYK-1", severity: "high", packageName: "pkg-a", version: "1.0.0" },
              { id: "SNYK-2", severity: "medium", packageName: "pkg-b", version: "2.0.0" },
              { id: "SNYK-3", severity: "critical", packageName: "pkg-c", version: "3.0.0" },
            ],
          },
        ]),
        1,
      );
      if (oss.length !== 2) fail(`snyk plant: oss sample kept ${oss.length} findings, expected the de-duplicated high+critical pair`);

      // (7) Missing CLI/login: fail in CI, one SKIPPED line locally.
      const ciMissingCli = snykAvailabilityDecision({ cliAvailable: false, loggedIn: false, isCI: true });
      if (ciMissingCli.action !== "fail") fail("snyk plant: missing CLI in CI did not fail");
      const ciMissingLogin = snykAvailabilityDecision({ cliAvailable: true, loggedIn: false, isCI: true });
      if (ciMissingLogin.action !== "fail") fail("snyk plant: missing login in CI did not fail");
      const localMissingCli = snykAvailabilityDecision({ cliAvailable: false, loggedIn: false, isCI: false });
      if (localMissingCli.action !== "skip" || !localMissingCli.line.startsWith("snyk SKIPPED")) fail("snyk plant: missing CLI locally did not skip with one SKIPPED line");
      const localMissingLogin = snykAvailabilityDecision({ cliAvailable: true, loggedIn: false, isCI: false });
      if (localMissingLogin.action !== "skip" || !localMissingLogin.line.startsWith("snyk SKIPPED")) fail("snyk plant: missing login locally did not skip with one SKIPPED line");
      if (snykAvailabilityDecision({ cliAvailable: true, loggedIn: true, isCI: true }).action !== "run") fail("snyk plant: a ready scanner was not cleared to run");
      if (!snykMonitorEnabled("true") || snykMonitorEnabled("false") || snykMonitorEnabled(undefined)) fail("snyk plant: monitor gate misread its env value");

      // (8) Affected inputs: code and package manifests count; prose does not.
      for (const file of ["packages/x/src/a.ts", "apps/api/package.json", "pnpm-lock.yaml", "tools/x.py", "src/a.mjs"]) {
        if (!isSnykInput(file)) fail(`snyk plant: ${file} is a snyk input but was judged irrelevant`);
      }
      for (const file of ["docs/guide.md", "README.md", "assets/logo.png"]) {
        if (isSnykInput(file)) fail(`snyk plant: ${file} is not a snyk input but was judged relevant`);
      }
      if (SNYK_SEVERITY_THRESHOLD !== "high") fail("snyk plant: threshold constant changed unexpectedly");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
};
