import { posix } from "node:path";

/** Sonar's own limit: new-code coverage below this percent fails the SonarQube Cloud quality gate. */
export const NEW_CODE_COVERAGE_MINIMUM_PERCENT = 80;

export type NewCodeFileCoverage = {
  file: string;
  linesToCover: number;
  coveredLines: number;
  branchesToCover: number;
  coveredBranches: number;
  uncoveredLines: number[];
  uncoveredBranchLines: number[];
};

export type NewCodeCoverage = {
  /** Null when there is nothing to cover. */
  percent: number | null;
  coveredLines: number;
  linesToCover: number;
  coveredBranches: number;
  branchesToCover: number;
  files: NewCodeFileCoverage[];
  /** Non-excluded changed files with no matching lcov record; they contribute nothing above. */
  filesWithoutCoverageData: string[];
};

/**
 * The exclusion patterns Sonar is told to leave out, read from
 * `sonar-project.properties` text: `sonar.coverage.exclusions` is about
 * coverage, `sonar.exclusions` about analysis; new-code coverage leaves
 * out files either list names.
 */
export function parseSonarExclusionPatterns(propertiesText: string): string[] {
  const unfolded = propertiesText.replace(/\\\r?\n/gu, "");
  const patterns: string[] = [];
  for (const rawLine of unfolded.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#") || line.startsWith("!")) continue;
    const equals = line.indexOf("=");
    if (equals < 0) continue;
    const key = line.slice(0, equals).trim();
    if (key !== "sonar.coverage.exclusions" && key !== "sonar.exclusions") continue;
    for (const part of line.slice(equals + 1).split(",")) {
      const pattern = part.trim();
      if (pattern.length > 0) patterns.push(pattern);
    }
  }
  return patterns;
}

export function globToRegExp(pattern: string): RegExp {
  let source = "^";
  let index = 0;
  while (index < pattern.length) {
    if (pattern.startsWith("**/", index)) {
      source += "(?:.*/)?";
      index += 3;
    } else if (pattern.startsWith("/**", index) && index + 3 === pattern.length) {
      source += "(?:/.*)?";
      index += 3;
    } else if (pattern.startsWith("**", index)) {
      source += ".*";
      index += 2;
    } else if (pattern[index] === "*") {
      source += "[^/]*";
      index += 1;
    } else if (pattern[index] === "?") {
      source += "[^/]";
      index += 1;
    } else {
      source += (pattern[index] as string).replace(/[.*+^${}()|[\]\\]/gu, "\\$&");
      index += 1;
    }
  }
  return new RegExp(`${source}$`, "u");
}

function isExcluded(file: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(file));
}

/**
 * New line numbers per file from a `git diff -U0` text. A hunk header's
 * new-side range gives the lines; a range of length zero (a deletion)
 * adds none, and a deleted file's `/dev/null` side is not a file.
 */
export function parseChangedLines(diffText: string): Map<string, Set<number>> {
  const changed = new Map<string, Set<number>>();
  let current: string | undefined;
  for (const line of diffText.split("\n")) {
    if (line.startsWith("diff --git ")) {
      current = undefined;
    } else if (line.startsWith("+++ ")) {
      const target = line.slice(4).trim();
      if (target === "/dev/null") {
        current = undefined;
      } else {
        const unquoted = target.startsWith('"') && target.endsWith('"') ? target.slice(1, -1) : target;
        current = unquoted.startsWith("b/") ? unquoted.slice(2) : unquoted;
      }
    } else if (current !== undefined) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u.exec(line);
      if (hunk !== null) {
        const start = Number(hunk[1]);
        const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
        if (count > 0) {
          let lines = changed.get(current);
          if (lines === undefined) {
            lines = new Set<number>();
            changed.set(current, lines);
          }
          for (let number = start; number < start + count; number += 1) lines.add(number);
        }
      }
    }
  }
  return changed;
}

/**
 * Changed lines with code in a file Sonar analyses but gets no coverage data
 * for: it counts every one as untested. Python never has data, a script none
 * when no test loads it. TypeScript is left to the caller's note, since a file
 * without data may hold types only.
 */
export function untestedLinesWithoutData(file: string, text: string, changed: ReadonlySet<number>): number[] {
  const comment = file.endsWith(".py") ? /^\s*#/u : /^\s*(?:\/\/|\/?\*)/u;
  if (!/\.(?:py|[cm]?js)$/u.test(file)) return [];
  const lines = text.split("\n");
  return [...changed].filter((line) => {
    const code = lines[line - 1] ?? "";
    return /\w/u.test(code) && !comment.test(code);
  });
}

type LcovRecord = {
  lines: Map<number, boolean>;
  branches: Map<string, { line: number; covered: boolean }>;
};

function cleanLcovPath(raw: string): string {
  let path = raw.trim().replace(/\\/gu, "/");
  while (path.startsWith("./")) path = path.slice(2);
  const normalized = posix.normalize(path);
  return normalized;
}

function parseLcov(lcovText: string): Map<string, LcovRecord> {
  const records = new Map<string, LcovRecord>();
  let current: LcovRecord | undefined;
  for (const rawLine of lcovText.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("SF:")) {
      const file = cleanLcovPath(line.slice(3));
      current = records.get(file);
      if (current === undefined) {
        current = { lines: new Map<number, boolean>(), branches: new Map<string, { line: number; covered: boolean }>() };
        records.set(file, current);
      }
    } else if (current !== undefined && line.startsWith("DA:")) {
      const parts = line.slice(3).split(",");
      const number = Number(parts[0]);
      const hits = parts[1] ?? "";
      if (Number.isInteger(number)) {
        const covered = hits !== "-" && hits !== "" && Number(hits) > 0;
        current.lines.set(number, (current.lines.get(number) ?? false) || covered);
      }
    } else if (current !== undefined && line.startsWith("BRDA:")) {
      const parts = line.slice(5).split(",");
      const number = Number(parts[0]);
      if (Number.isInteger(number) && parts.length >= 4) {
        const key = `${number}:${parts[1] ?? ""}:${parts[2] ?? ""}`;
        const taken = parts[3] ?? "-";
        const covered = taken !== "-" && taken !== "" && Number(taken) > 0;
        const existing = current.branches.get(key);
        current.branches.set(key, { line: number, covered: (existing?.covered ?? false) || covered });
      }
    } else if (line === "end_of_record") {
      current = undefined;
    }
  }
  return records;
}

function recordsForFile(file: string, records: ReadonlyMap<string, LcovRecord>): LcovRecord[] {
  const exact = records.get(file);
  if (exact !== undefined) return [exact];
  const suffixMatches: LcovRecord[] = [];
  for (const [path, record] of records) {
    if (path.endsWith(`/${file}`)) suffixMatches.push(record);
  }
  return suffixMatches;
}

/**
 * New-code coverage the way Sonar counts it, over changed lines only:
 * (covered lines + covered branch conditions) / (lines to cover +
 * conditions to cover). A line is to cover when the lcov record names
 * it in a `DA:` entry or on a `BRDA:` branch, so type-only and comment
 * lines never count, and a line is covered when its `DA:` hits or any
 * branch on it was taken. A branch condition counts when its line
 * changed. When
 * several lcov records name the same file, a line or condition is
 * covered if any record covers it, and counted once. Files matching
 * any exclusion pattern are left out entirely.
 */
export function newCodeCoverage(
  lcovText: string,
  changedLines: ReadonlyMap<string, ReadonlySet<number>>,
  exclusionPatterns: readonly string[],
): NewCodeCoverage {
  const patterns = exclusionPatterns.map((pattern) => globToRegExp(pattern));
  const records = parseLcov(lcovText);
  const files: NewCodeFileCoverage[] = [];
  const filesWithoutCoverageData: string[] = [];
  let coveredLines = 0;
  let linesToCover = 0;
  let coveredBranches = 0;
  let branchesToCover = 0;

  for (const file of [...changedLines.keys()].sort((a, b) => a.localeCompare(b))) {
    if (isExcluded(file, patterns)) continue;
    const changed = changedLines.get(file) as ReadonlySet<number>;
    if (changed.size === 0) continue;
    const fileRecords = recordsForFile(file, records);
    if (fileRecords.length === 0) {
      filesWithoutCoverageData.push(file);
      continue;
    }
    const lineCovered = new Map<number, boolean>();
    const branchCovered = new Map<string, { line: number; covered: boolean }>();
    for (const record of fileRecords) {
      for (const [number, covered] of record.lines) {
        lineCovered.set(number, (lineCovered.get(number) ?? false) || covered);
      }
      for (const [key, branch] of record.branches) {
        const existing = branchCovered.get(key);
        branchCovered.set(key, { line: branch.line, covered: (existing?.covered ?? false) || branch.covered });
      }
    }

    const branchLineCovered = new Map<number, boolean>();
    for (const branch of branchCovered.values()) {
      branchLineCovered.set(branch.line, (branchLineCovered.get(branch.line) ?? false) || branch.covered);
    }
    const coverable = new Set<number>([...lineCovered.keys(), ...branchLineCovered.keys()]);
    const fileLinesToCover = [...changed].filter((number) => coverable.has(number)).sort((a, b) => a - b);
    const uncoveredLines = fileLinesToCover.filter(
      (number) => lineCovered.get(number) !== true && branchLineCovered.get(number) !== true,
    );
    const fileBranches = [...branchCovered.values()].filter((branch) => changed.has(branch.line));
    const uncoveredBranchLines = [
      ...new Set(fileBranches.filter((branch) => !branch.covered).map((branch) => branch.line)),
    ].sort((a, b) => a - b);
    const fileCoveredLines = fileLinesToCover.length - uncoveredLines.length;
    const fileCoveredBranches = fileBranches.length - fileBranches.filter((branch) => !branch.covered).length;

    coveredLines += fileCoveredLines;
    linesToCover += fileLinesToCover.length;
    coveredBranches += fileCoveredBranches;
    branchesToCover += fileBranches.length;

    if (fileLinesToCover.length > 0 || fileBranches.length > 0) {
      files.push({
        file,
        linesToCover: fileLinesToCover.length,
        coveredLines: fileCoveredLines,
        branchesToCover: fileBranches.length,
        coveredBranches: fileCoveredBranches,
        uncoveredLines,
        uncoveredBranchLines,
      });
    }
  }

  const totalToCover = linesToCover + branchesToCover;
  return {
    percent: totalToCover === 0 ? null : ((coveredLines + coveredBranches) * 100) / totalToCover,
    coveredLines,
    linesToCover,
    coveredBranches,
    branchesToCover,
    files,
    filesWithoutCoverageData: filesWithoutCoverageData.sort((a, b) => a.localeCompare(b)),
  };
}

/** Adds to `result` the changed code that no report names, as untested lines; `readSource` answers undefined for a deleted file. */
export function countFilesWithoutData(
  result: NewCodeCoverage,
  changed: ReadonlyMap<string, ReadonlySet<number>>,
  readSource: (file: string) => string | undefined,
): void {
  for (const file of result.filesWithoutCoverageData) {
    const text = readSource(file);
    const uncoveredLines = text === undefined ? [] : untestedLinesWithoutData(file, text, changed.get(file) ?? new Set());
    if (uncoveredLines.length === 0) continue;
    result.linesToCover += uncoveredLines.length;
    result.files.push({ file, linesToCover: uncoveredLines.length, coveredLines: 0, branchesToCover: 0, coveredBranches: 0, uncoveredLines, uncoveredBranchLines: [] });
    result.percent = (100 * (result.coveredLines + result.coveredBranches)) / (result.linesToCover + result.branchesToCover);
  }
}
