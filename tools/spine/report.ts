/**
 * Short CI failure reports for spine runs (CIDENSE).
 *
 * A failed spine step writes one report of at most 40 lines: the same text at
 * the end of the step log (between the REPORT_BEGIN/REPORT_END markers that
 * `pnpm ci:why` extracts), in the GitHub job summary, and as `::error`
 * annotations. The full captured output of every command a check ran is
 * written to a log file the workflow uploads as an artifact, and the report
 * names that artifact. Nothing here reads or prints environment values; the
 * only text used is test/command output, as already shown in the step log.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const REPORT_BEGIN = "=== CI FAILURE REPORT ===";
export const REPORT_END = "=== END CI FAILURE REPORT ===";
export const REPORT_MAX_LINES = 40;
export const FALLBACK_TAIL_LINES = 30;
export const ANNOTATION_LIMIT = 10;

export type PackageRef = { name: string; dir: string };

export type Failure = {
  check: string;
  pkg?: string;
  file?: string;
  line?: number;
  test?: string;
  /** Assertion/error text (expected/received when the runner printed them). */
  detail: string;
  reproduce: string;
  timedOut?: boolean;
  cancelled?: boolean;
};

export type CheckOutcome = {
  name: string;
  /** False only for a failure that blocks. */
  ok: boolean;
  durationMs: number;
  error?: string;
  /** A failure that blocks nothing, because the check only reports for now. */
  reported?: string;
  turboCached?: number;
  turboTotal?: number;
  /** Full output of every command the check ran, when captured (see lib.runCmd). */
  fullOutput?: string;
};

/**
 * Per-check capture shared with lib.runCmd through AsyncLocalStorage: every
 * command the check runs appends its full output here, and Turbo cache stats
 * are totalled. The runner creates one store per check, so parallel checks
 * never mix.
 */
export type CheckCapture = {
  outputs: string[];
  chars: number;
  turboCached: number;
  turboTotal: number;
  hasTurbo: boolean;
};

export const checkCaptureStorage = new AsyncLocalStorage<CheckCapture>();

export function newCheckCapture(): CheckCapture {
  return { outputs: [], chars: 0, turboCached: 0, turboTotal: 0, hasTurbo: false };
}

const CAPTURE_MAX_CHARS = 16_000_000;

export function recordCaptureOutput(capture: CheckCapture, output: string): void {
  if (output.length === 0) return;
  capture.outputs.push(output);
  capture.chars += output.length;
  while (capture.chars > CAPTURE_MAX_CHARS && capture.outputs.length > 1) {
    const dropped = capture.outputs.shift() as string;
    capture.chars -= dropped.length;
  }
}

/** `Cached:    9 cached, 42 total` from a Turbo summary; the last one wins. */
export function parseTurboCacheStats(output: string): { cached: number; total: number } | undefined {
  let found: { cached: number; total: number } | undefined;
  for (const match of stripAnsi(output).matchAll(/Cached:\s*(\d+) cached,\s*(\d+) total/g)) {
    found = { cached: Number(match[1]), total: Number(match[2]) };
  }
  return found;
}

/** One line for a passing check: name, time, and Turbo cache reuse when it ran Turbo. */
/** The result of a check that threw: a blocking failure, or a report while the check is report-only. */
export function outcomeOfError(check: { name: string; reportOnlyUntil?: string }, error: unknown, durationMs: number): CheckOutcome {
  const message = String(error);
  if (check.reportOnlyUntil === undefined) return { name: check.name, ok: false, durationMs, error: message };
  return { name: check.name, ok: true, durationMs, reported: `${message}\n(blocks nothing until ${check.reportOnlyUntil})` };
}

/** PASS, FAIL or REPORTED, so a report-only failure never reads as a pass. */
export function outcomeStatus(outcome: CheckOutcome): "PASS" | "FAIL" | "REPORTED" {
  if (!outcome.ok) return "FAIL";
  return outcome.reported === undefined ? "PASS" : "REPORTED";
}

/** The line for a check that threw. A report shows its whole message, as no failure report follows it. */
export function formatErrorLine(outcome: CheckOutcome): string {
  const message = outcome.error ?? outcome.reported ?? "failed";
  const text = outcome.ok ? message : message.split("\n")[0];
  return `${outcome.name} ${outcomeStatus(outcome)} ${(outcome.durationMs / 1000).toFixed(1)}s :: ${text}`;
}

export function formatPassLine(outcome: CheckOutcome): string {
  const base = `${outcome.name} PASS ${(outcome.durationMs / 1000).toFixed(1)}s`;
  if (outcome.turboTotal !== undefined && outcome.turboTotal > 0) {
    return `${base} turbo-cache ${outcome.turboCached ?? 0}/${outcome.turboTotal}`;
  }
  return base;
}

export function stripAnsi(text: string): string {
  return text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: ESC/BEL escapes are the matched subject, as in portless-server.ts
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: ESC escape is the matched subject, as in portless-server.ts
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

const SECRET_ASSIGNMENT = /\b([A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY)[A-Za-z0-9_]*\s*[:=]\s*)\S+/gi;

/**
 * Undo one `gh run view --log` line prefix (`job<tab>step<tab>timestamp `).
 * Returns the line unchanged when it does not carry that prefix.
 */
export function stripGhLogPrefix(line: string): string {
  const firstTab = line.indexOf("\t");
  if (firstTab < 0) return line;
  const secondTab = line.indexOf("\t", firstTab + 1);
  if (secondTab < 0) return line;
  const rest = line.slice(secondTab + 1);
  const stamp = /^\d{4}-\d{2}-\d{2}T\S+(?:\s([\s\S]*))?$/.exec(rest);
  return stamp !== null ? (stamp[1] ?? "") : line;
}

/** One report-safe line: ANSI gone, env-secret assignments redacted, length capped. */
export function sanitizeLine(line: string, maxChars = 220): string {
  const clean = stripAnsi(line).replace(SECRET_ASSIGNMENT, "$1<redacted>").replace(/\s+$/, "");
  return clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}…` : clean;
}

function truncate(text: string, maxChars: number): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > maxChars ? `${oneLine.slice(0, maxChars - 1)}…` : oneLine;
}

/** Deepest workspace package whose directory contains `file`, when known. */
function packageFor(repoFile: string, packages: readonly PackageRef[]): PackageRef | undefined {
  let best: PackageRef | undefined;
  for (const pkg of packages) {
    if (repoFile.startsWith(`${pkg.dir}/`) && (best === undefined || pkg.dir.length > best.dir.length)) best = pkg;
  }
  return best;
}

/**
 * Repo-relative form of a path as printed by a tool: absolute paths are cut
 * at the first packages/apps/tools segment, a leading `./` is dropped, and a
 * package-relative path is joined onto its package directory when the Turbo
 * task prefix named the package.
 */
export function repoRelativeFile(file: string, pkg: string | undefined, packages: readonly PackageRef[]): string {
  const trimmed = stripAnsi(file).trim().replace(/^['"]|['"]$/g, "");
  for (const root of ["packages/", "apps/", "tools/", ".github/"]) {
    const at = trimmed.indexOf(root);
    if (at > 0) return trimmed.slice(at);
  }
  const noDot = trimmed.startsWith("./") ? trimmed.slice(2) : trimmed;
  if (pkg !== undefined && !noDot.startsWith("/") && !noDot.includes("..")) {
    const owner = packages.find((candidate) => candidate.name === pkg);
    if (owner !== undefined) return `${owner.dir}/${noDot}`;
  }
  return noDot;
}

function isTimeoutText(text: string): boolean {
  return /timed out after \d+ms/i.test(text) || /\bTIMED OUT\b/.test(text);
}

function isCancelledText(text: string): boolean {
  return /\bcancelled\b|\bcanceled\b|AbortError|aborted:/i.test(text);
}

/** The one local command that reproduces a failure, most specific first. */
export function reproduceFor(failure: Omit<Failure, "reproduce">): string {
  const { check, pkg, file, test } = failure;
  if (file?.endsWith(".py")) return `mise exec -- python3 ${file}`;
  if (file?.endsWith(".test.ts") || file?.endsWith(".test.tsx")) {
    if (pkg !== undefined && (check === "unit" || check === "admin-ui")) return `pnpm --filter ${pkg} run test:unit`;
    const base = `pnpm exec vitest run ${file}`;
    return test !== undefined && test.length <= 80 ? `${base} -t ${JSON.stringify(test.split(" > ").at(-1) ?? test)}` : base;
  }
  if (pkg !== undefined && check === "typecheck") return `pnpm --filter ${pkg} run typecheck`;
  if (pkg !== undefined && check === "build") return `pnpm --filter ${pkg} run build`;
  if (pkg !== undefined && check === "lint") return `pnpm --filter ${pkg} run lint`;
  if (file !== undefined && check === "workflows") return "pnpm spine --only workflows";
  return `pnpm spine --only ${check}`;
}

type NormLine = { text: string; pkg?: string };

/**
 * Output lines with line-type noise removed: ANSI, GitHub log prefixes
 * (`job<tab>step<tab>timestamp`), Turbo `pkg:task:` prefixes (kept as the
 * line's package), and Turbo group markers. `::error` workflow commands from
 * an earlier annotation pass are dropped so re-parsing a log cannot loop.
 */
function normalizeLines(text: string): NormLine[] {
  const out: NormLine[] = [];
  let groupPkg: string | undefined;
  for (const raw of stripAnsi(text).split("\n")) {
    const line = stripGhLogPrefix(raw.replace(/\r$/, "").replace(/^﻿/, ""));
    const group = /^(?:::group::|##\[group\])(\S+)\s*$/.exec(line.trim());
    if (group?.[1] !== undefined) {
      const label = group[1];
      const colon = label.indexOf(":");
      groupPkg = colon > 0 ? label.slice(0, colon) : undefined;
      continue;
    }
    if (/^(?:::endgroup::|##\[endgroup\])/.test(line.trim())) {
      groupPkg = undefined;
      continue;
    }
    if (/^::(error|warning|notice|debug)\s/.test(line.trim())) continue;
    const turbo = /^(@[\w.-]+\/[\w.-]+|[\w.-]+):(build|typecheck|test:unit|test|lint|architecture):\s?(.*)$/.exec(line);
    if (turbo?.[1] !== undefined && turbo?.[3] !== undefined) {
      out.push({ text: turbo[3], pkg: turbo[1] });
      continue;
    }
    out.push(groupPkg !== undefined ? { text: line, pkg: groupPkg } : { text: line });
  }
  return out;
}

const FILE_EXT = "(?:ts|tsx|js|jsx|mjs|cjs|json|yml|yaml|py|css|scss|html)";

function locationIn(line: string): { file: string; line: number } | undefined {
  const match = new RegExp(String.raw`(\S+\.${FILE_EXT}):(\d+)(?::\d+)?`).exec(line);
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  return { file: match[1], line: Number(match[2]) };
}

function detailAfter(lines: NormLine[], start: number, span: number, pattern: RegExp): string | undefined {
  for (let i = start; i < Math.min(lines.length, start + span); i += 1) {
    const hit = pattern.exec(lines[i]?.text ?? "");
    if (hit?.[1] !== undefined) return hit[1];
  }
  return undefined;
}

function vitestFailures(check: string, lines: NormLine[], packages: readonly PackageRef[]): Failure[] {
  const failures: Failure[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const text = lines[i]?.text.trim() ?? "";
    const head = /^FAIL\s+(\S+)(?:\s+>\s+(.+))?$/.exec(text);
    if (head?.[1] === undefined) continue;
    const file = repoRelativeFile(head[1], lines[i]?.pkg, packages);
    const test = head[2]?.trim();
    // This failure's block ends at the next FAIL head (or 15 lines out).
    const nextHead = lines.findIndex((line, index) => index > i && /^\s*FAIL\s+\S/.test(line.text));
    const blockEnd = Math.min(lines.length, i + 16, nextHead < 0 ? lines.length : nextHead);
    const span = lines.slice(i + 1, blockEnd);
    const timedOut = span.some((line) => /Test timed out|timed out in/i.test(line.text));
    const assertion = detailAfter(lines, i + 1, blockEnd - i - 1, /^\s*(?:[A-Za-z]*Error):\s*(.+)$/);
    const diffValue = (marker: string) => {
      for (let j = i + 1; j < blockEnd; j += 1) {
        const diffText = (lines[j]?.text ?? "").trim();
        if (diffText.startsWith(`${marker} `) && diffText !== `${marker} Expected` && diffText !== `${marker} Received`) {
          return diffText.slice(2).split(" ")[0];
        }
      }
      return undefined;
    };
    const expected = diffValue("-");
    const received = diffValue("+");
    let detail = assertion !== undefined ? truncate(`Error: ${assertion}`, 180) : "test failed";
    if (expected !== undefined && received !== undefined && !timedOut) {
      detail = `${detail} (expected ${truncate(expected, 60)}, received ${truncate(received, 60)})`;
    }
    let locFile = file;
    let locLine: number | undefined;
    for (const line of span) {
      const loc = locationIn(line.text.replace(/^.*❯\s+/, ""));
      if (loc !== undefined && /❯/.test(line.text)) {
        locFile = repoRelativeFile(loc.file, lines[i]?.pkg, packages);
        locLine = loc.line;
        break;
      }
    }
    const failure: Omit<Failure, "reproduce"> = {
      check,
      ...(lines[i]?.pkg !== undefined ? { pkg: lines[i]?.pkg } : {}),
      file: locFile,
      ...(locLine !== undefined ? { line: locLine } : {}),
      ...(test !== undefined ? { test } : {}),
      detail,
      ...(timedOut ? { timedOut: true } : {}),
    };
    failures.push({ ...failure, reproduce: reproduceFor(failure) });
  }
  return failures;
}

/**
 * An error thrown outside every test (left-over work after a test file ended)
 * fails a run whose tests all passed, so there is no FAIL line to read.
 */
function unhandledVitestErrors(check: string, lines: NormLine[], packages: readonly PackageRef[]): Failure[] {
  const failures: Failure[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const origin = /^This error originated in "([^"]+)" test file/.exec(lines[i]?.text.trim() ?? "");
    if (origin?.[1] === undefined) continue;
    let detail = "error outside any test";
    for (let j = i - 1; j >= Math.max(0, i - 80); j -= 1) {
      const text = (lines[j]?.text ?? "").trim();
      if (/^⎯+\s*(?:Uncaught Exception|Unhandled Rejection|Unhandled Errors?)/.test(text)) {
        const message = lines.slice(j + 1, i).find((line) => line.text.trim().length > 0)?.text.trim();
        if (message !== undefined) detail = `outside any test: ${message}`;
        break;
      }
    }
    const pkg = lines[i]?.pkg;
    const failure: Omit<Failure, "reproduce"> = {
      check,
      ...(pkg !== undefined ? { pkg } : {}),
      file: repoRelativeFile(origin[1], pkg, packages),
      detail: truncate(detail, 180),
    };
    failures.push({ ...failure, reproduce: reproduceFor(failure) });
  }
  return failures;
}

function tscFailures(check: string, lines: NormLine[], packages: readonly PackageRef[]): Failure[] {
  const seen = new Set<string>();
  const failures: Failure[] = [];
  const patterns = [
    new RegExp(String.raw`^(.+?\.${FILE_EXT})\((\d+),(\d+)\):\s*error\s+(TS\d+):\s*(.*)$`),
    new RegExp(String.raw`^(.+?\.${FILE_EXT}):(\d+):(\d+)\s*-\s*error\s+(TS\d+):\s*(.*)$`),
  ];
  for (const line of lines) {
    for (const pattern of patterns) {
      const match = pattern.exec(line.text.trim());
      if (match?.[1] === undefined) continue;
      const file = repoRelativeFile(match[1], line.pkg, packages);
      const at = `${file}:${match[2]}:${match[4]}`;
      if (seen.has(at)) break;
      seen.add(at);
      const owner = line.pkg !== undefined ? { name: line.pkg } : packageFor(file, packages);
      const failure: Omit<Failure, "reproduce"> = {
        check,
        ...(owner?.name !== undefined ? { pkg: owner.name } : {}),
        file,
        line: Number(match[2]),
        detail: truncate(`${match[4]}: ${match[5] ?? ""}`, 180),
      };
      failures.push({ ...failure, reproduce: reproduceFor(failure) });
      break;
    }
  }
  return failures;
}

function pythonFailures(check: string, lines: NormLine[], packages: readonly PackageRef[]): Failure[] {
  const failures: Failure[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const head = /^(FAIL|ERROR):\s+(\S+)\s+\(([^)]+)\)/.exec(lines[i]?.text.trim() ?? "");
    if (head?.[2] === undefined) continue;
    const span = lines.slice(i + 1, i + 14);
    let file: string | undefined;
    let atLine: number | undefined;
    for (const line of span) {
      const loc = /File "([^"]+)", line (\d+)/.exec(line.text);
      if (loc?.[1] !== undefined) {
        file = repoRelativeFile(loc[1], undefined, packages);
        atLine = Number(loc[2]);
        break;
      }
    }
    const assertion = span.find((line) => /^(AssertionError|[A-Za-z_.]*Error|[A-Za-z_.]*Exception):/.test(line.text.trim()))?.text.trim();
    // python check lines name the file (`<path> exited 1; failing: <tests>`); prefer it.
    const ownerLine = lines
      .slice(Math.max(0, i - 35), i + 1)
      .find((line) => /\.py\b.*\bexited\b.*\bfailing:/.test(line.text));
    if (file === undefined && ownerLine !== undefined) {
      file = repoRelativeFile(/^\s*(\S+\.py)\b/.exec(ownerLine.text)?.[1] ?? "", undefined, packages) || undefined;
    }
    const failure: Omit<Failure, "reproduce"> = {
      check,
      ...(file !== undefined && file.length > 0 ? { file } : {}),
      ...(atLine !== undefined ? { line: atLine } : {}),
      test: head[3],
      detail: assertion !== undefined ? truncate(assertion, 180) : truncate(`${head[1]}: ${head[2]}`, 180),
    };
    failures.push({ ...failure, reproduce: reproduceFor(failure) });
  }
  if (failures.length > 0) return failures;
  // Whole-file failures (import error, script exit) have no FAIL: line: the
  // python check's own summary line is the recognised shape.
  for (let i = 0; i < lines.length; i += 1) {
    const summary = /^\s*(\S+\.py)\s+exited\s+(\d+);\s*failing:\s*(.+)$/.exec(lines[i]?.text ?? "");
    if (summary?.[1] === undefined) continue;
    const span = lines.slice(i + 1, i + 32);
    const lastError = [...span].reverse().find((line) => /:\s*.*(?:Error|Exception)/.test(line.text) || /exited|ModuleNotFound|ImportError/.test(line.text))?.text;
    const failure: Omit<Failure, "reproduce"> = {
      check,
      file: repoRelativeFile(summary[1], undefined, packages),
      test: truncate(summary[3] ?? "", 80) || undefined,
      detail: truncate(lastError ?? `python exited ${summary[2]}`, 180),
    };
    failures.push({ ...failure, reproduce: reproduceFor(failure) });
  }
  return failures;
}

function diagnosticFailures(check: string, lines: NormLine[], packages: readonly PackageRef[]): Failure[] {
  const failures: Failure[] = [];
  const withColon = new RegExp(String.raw`^(\S+\.${FILE_EXT}):(\d+):(\d+):\s+(.+)$`);
  const biomeStyle = new RegExp(String.raw`^(\S+\.${FILE_EXT}):(\d+):(\d+)\s+(lint/\S+.*)$`);
  for (let i = 0; i < lines.length; i += 1) {
    const text = lines[i]?.text.trim() ?? "";
    const match = withColon.exec(text) ?? biomeStyle.exec(text);
    if (match?.[1] === undefined) continue;
    if (/error TS\d+/.test(text)) continue;
    const file = repoRelativeFile(match[1], lines[i]?.pkg, packages);
    const owner = lines[i]?.pkg !== undefined ? { name: lines[i]?.pkg as string } : packageFor(file, packages);
    let detail = truncate(match[4] ?? "", 160);
    if (detail.includes("lint/")) {
      const rule = detail.split(/\s+/)[0] ?? detail;
      const message = detailAfter(lines, i + 1, 6, /^\s*[⚠✖]\s+(.+)$/);
      detail = truncate(message !== undefined ? `${rule}: ${message}` : rule, 180);
    }
    const failure: Omit<Failure, "reproduce"> = {
      check,
      ...(owner?.name !== undefined ? { pkg: owner.name } : {}),
      file,
      line: Number(match[2]),
      detail,
    };
    failures.push({ ...failure, reproduce: reproduceFor(failure) });
  }
  return failures;
}

/**
 * Failures recognised in one check's error/output text. Sources are merged
 * and de-duplicated so a Turbo-prefixed Vitest block, a bare Vitest block in
 * the check's own summary, and a tsc line are each reported once.
 */
export function extractFailures(check: string, text: string, packages: readonly PackageRef[] = []): Failure[] {
  const lines = normalizeLines(text);
  const all = [
    ...vitestFailures(check, lines, packages),
    ...unhandledVitestErrors(check, lines, packages),
    ...tscFailures(check, lines, packages),
    ...pythonFailures(check, lines, packages),
    ...diagnosticFailures(check, lines, packages),
  ];
  const seen = new Set<string>();
  const unique: Failure[] = [];
  for (const failure of all) {
    const key = [failure.file ?? "", failure.line ?? "", failure.test ?? "", failure.detail.slice(0, 60)].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(failure);
  }
  // The same test can appear twice (a check's FAIL-name summary, then the
  // full block with location and diff): keep one entry, upgraded with the
  // richer fields.
  const byTest = new Map<string, Failure>();
  const merged: Failure[] = [];
  for (const failure of unique) {
    if (failure.file === undefined || failure.test === undefined) {
      merged.push(failure);
      continue;
    }
    const key = `${failure.check}|${failure.file}|${failure.test}`;
    const existing = byTest.get(key);
    if (existing === undefined) {
      byTest.set(key, failure);
      merged.push(failure);
      continue;
    }
    if (existing.line === undefined && failure.line !== undefined) existing.line = failure.line;
    if (failure.detail.length > existing.detail.length) existing.detail = failure.detail;
    existing.timedOut = (existing.timedOut ?? false) || (failure.timedOut ?? false) || undefined;
  }
  unique.splice(0, unique.length, ...merged);
  if (unique.length === 0) {
    const timeout = detailAfter(lines, 0, lines.length, /timed out after (\S+)/);
    const failure: Omit<Failure, "reproduce"> = {
      check,
      detail: timeout !== undefined ? `timed out after ${timeout}` : "check failed",
      ...(isTimeoutText(text) ? { timedOut: true } : isCancelledText(text) ? { cancelled: true } : {}),
    };
    return [{ ...failure, reproduce: reproduceFor(failure) }];
  }
  return unique;
}

function failureHeadline(failure: Failure): string {
  const where = failure.file !== undefined ? `${failure.file}${failure.line !== undefined ? `:${failure.line}` : ""}` : "";
  const parts = [
    failure.timedOut === true ? "TIMED OUT" : failure.cancelled === true ? "CANCELLED" : "✗",
    failure.check,
    failure.pkg !== undefined ? `[${failure.pkg}]` : "",
    where,
    failure.test !== undefined ? failure.test : "",
  ].filter((part) => part.length > 0);
  return sanitizeLine(parts.join(" "), 200);
}

function tailLines(text: string, count: number): string[] {
  const lines = stripAnsi(text)
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line.trim().length > 0)
    .slice(-count);
  return lines.map((line) => sanitizeLine(line));
}

export type Report = { lines: string[]; failures: Failure[]; annotations: string[] };

/**
 * The short report for a set of check outcomes: at most `maxLines` lines,
 * every failed check named, recognised failures first, unrecognised failures
 * shown as their last lines, and anything cut off counted on the last line.
 */
export function buildReport(
  outcomes: readonly CheckOutcome[],
  opts: { packages?: readonly PackageRef[]; fullLogLabel: string; maxLines?: number } = { fullLogLabel: "full log" },
): Report {
  const maxLines = opts.maxLines ?? REPORT_MAX_LINES;
  const packages = opts.packages ?? [];
  const failed = outcomes.filter((outcome) => !outcome.ok);
  const failures: Failure[] = [];
  const unrecognised: CheckOutcome[] = [];
  for (const outcome of failed) {
    const fromError = outcome.error !== undefined ? extractFailures(outcome.name, outcome.error, packages) : [];
    const recognised = fromError.filter((failure) => failure.detail !== "check failed" || failure.timedOut === true || failure.cancelled === true);
    if (recognised.length > 0) {
      failures.push(...recognised);
      continue;
    }
    const fromOutput = outcome.fullOutput !== undefined ? extractFailures(outcome.name, outcome.fullOutput, packages) : [];
    const recognisedOutput = fromOutput.filter((failure) => failure.detail !== "check failed");
    if (recognisedOutput.length > 0) failures.push(...recognisedOutput);
    else unrecognised.push(outcome);
  }

  const lines: string[] = [];
  lines.push(
    sanitizeLine(
      `CI failures: ${failures.length} recognised failure(s) in ${failed.length} failed check(s): ${failed.map((outcome) => outcome.name).join(", ")}`,
      220,
    ),
  );
  lines.push(sanitizeLine(`full log: ${opts.fullLogLabel}`, 220));

  let hidden = 0;
  const pushCapped = (block: string[]): boolean => {
    if (lines.length + block.length > maxLines - 1) return false;
    lines.push(...block);
    return true;
  };

  for (const failure of failures) {
    const block = [failureHeadline(failure)];
    if (failure.detail.length > 0) block.push(sanitizeLine(`  ${failure.detail}`, 220));
    block.push(sanitizeLine(`  run: ${failure.reproduce}`, 220));
    if (!pushCapped(block)) hidden += 1;
  }

  for (const outcome of unrecognised) {
    const timedOut = outcome.error !== undefined && isTimeoutText(outcome.error);
    const cancelled = outcome.error !== undefined && isCancelledText(outcome.error);
    const tag = timedOut ? "TIMED OUT" : cancelled ? "CANCELLED" : "✗";
    const head = sanitizeLine(`${tag} ${outcome.name} failed — no recognised test failure; last ${FALLBACK_TAIL_LINES} lines:`, 220);
    const budget = maxLines - 1 - lines.length - 1;
    if (budget < 2) {
      hidden += 1;
      continue;
    }
    const tail = tailLines(outcome.fullOutput ?? outcome.error ?? "", Math.min(FALLBACK_TAIL_LINES, budget - 1));
    if (pushCapped([head, ...tail])) continue;
    hidden += 1;
  }

  if (hidden > 0) {
    const more = `… and ${hidden} more failure(s) — full log: ${opts.fullLogLabel}`;
    if (lines.length >= maxLines) lines[maxLines - 1] = sanitizeLine(more, 220);
    else lines.push(sanitizeLine(more, 220));
  }
  while (lines.length > maxLines) lines.pop();

  return { lines: lines.slice(0, maxLines), failures, annotations: annotationLines(failures) };
}

function escapeAnnotationData(text: string): string {
  return text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

function escapeAnnotationProperty(text: string): string {
  return escapeAnnotationData(text).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

/** One `::error` annotation per failure (GitHub shows at most 10 per step). */
export function annotationLines(failures: readonly Failure[]): string[] {
  return failures.slice(0, ANNOTATION_LIMIT).map((failure) => {
    const message = truncate(sanitizeLine(failure.test !== undefined ? `${failure.test}: ${failure.detail}` : failure.detail, 300), 300);
    const props: string[] = [`title=${escapeAnnotationProperty(failure.check)}`];
    if (failure.file !== undefined) {
      props.unshift(`file=${escapeAnnotationProperty(failure.file)}`);
      props.push(`line=${Math.max(1, failure.line ?? 1)}`);
      if (failure.line !== undefined) props.push(`endLine=${failure.line}`);
    }
    return `::error ${props.join(",")}::${escapeAnnotationData(message)}`;
  });
}

/** The delimited block `pnpm ci:why` extracts from a step log. */
export function extractReportBlocks(logText: string): string[][] {
  const blocks: string[][] = [];
  let current: string[] | undefined;
  for (const raw of stripAnsi(logText).split("\n")) {
    // GitHub log lines carry job/step/timestamp prefixes; undo those first.
    const text = stripGhLogPrefix(raw.replace(/\r$/, "").replace(/^﻿/, ""));
    if (text.trim() === REPORT_BEGIN) current = [];
    else if (text.trim() === REPORT_END && current !== undefined) {
      blocks.push(current);
      current = undefined;
    } else if (current !== undefined) current.push(text);
  }
  return blocks;
}

export type EmitReportOptions = {
  packages?: readonly PackageRef[];
  /** Directory the full log is written to (created); omit to skip the file. */
  logDir?: string;
  /** Name shown in the report for the full log (artifact name in CI). */
  fullLogLabel?: string;
  log?: (line: string) => void;
  /** Set false in tests to keep stdout clean; defaults to the GITHUB_ACTIONS env. */
  annotations?: boolean;
  /** Job-summary file to append to; defaults to $GITHUB_STEP_SUMMARY when set. */
  summaryFile?: string | false;
};

function writeFullLog(outcomes: readonly CheckOutcome[], logDir: string): string {
  mkdirSync(logDir, { recursive: true });
  const path = join(logDir, "spine.log");
  const sections = outcomes.map((outcome) => {
    const head = `===== ${outcome.name} ${outcomeStatus(outcome)} ${(outcome.durationMs / 1000).toFixed(1)}s =====`;
    const parts = [head];
    if (outcome.error !== undefined) parts.push(`--- check error ---\n${outcome.error}`);
    if (outcome.fullOutput !== undefined && outcome.fullOutput.length > 0) parts.push(`--- command output ---\n${outcome.fullOutput}`);
    return parts.join("\n");
  });
  // GitHub masks secrets in its logs, not in uploaded files: redact here too.
  writeFileSync(path, `${sections.join("\n\n").replace(SECRET_ASSIGNMENT, "$1<redacted>")}\n`);
  return path;
}

/**
 * Print the report (log end, between markers), write the full-log file, and
 * deliver the GitHub-only copies when their env is present: annotations only
 * under GITHUB_ACTIONS, the job summary only when GITHUB_STEP_SUMMARY names
 * a file. Locally the same report prints without either.
 */
export function emitReport(outcomes: readonly CheckOutcome[], opts: EmitReportOptions = {}): Report & { logPath?: string } {
  const log = opts.log ?? ((line: string) => console.log(line));
  const logPath = opts.logDir !== undefined ? writeFullLog(outcomes, opts.logDir) : undefined;
  const label = opts.fullLogLabel ?? logPath ?? "full log";
  const report = buildReport(outcomes, { packages: opts.packages, fullLogLabel: label });
  log(REPORT_BEGIN);
  for (const line of report.lines) log(line);
  log(REPORT_END);

  const summaryFile = opts.summaryFile === undefined ? process.env["GITHUB_STEP_SUMMARY"] : opts.summaryFile;
  if (summaryFile !== false && summaryFile !== undefined && summaryFile.length > 0) {
    try {
      appendFileSync(summaryFile, `\n## CI failures\n\n\`\`\`text\n${report.lines.join("\n")}\n\`\`\`\n`);
    } catch (error) {
      log(`ci-report: could not write job summary (${String(error)})`);
    }
  }

  const annotations = opts.annotations ?? process.env["GITHUB_ACTIONS"] === "true";
  if (annotations) for (const line of report.annotations) log(line);

  return { ...report, ...(logPath !== undefined ? { logPath } : {}) };
}
