import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO } from "../lib.js";
import {
  commandPath,
  compareReviewed,
  formatUnreviewed,
  isSnykInput,
  loadReviewed,
  parseCodeFindings,
  parseOssFindings,
  parseReviewedJson,
  SNYK_ORG,
  SNYK_SEVERITY_THRESHOLD,
  snykAvailabilityDecision,
  snykMonitorEnabled,
  type CodeFinding,
  type ReviewedFinding,
} from "./snyk.js";

const reviewedRow: ReviewedFinding = {
  ruleId: "javascript/PT",
  file: "src/server.ts",
  fingerprint: "fp-1",
  reason: "Contained by the path helper before the read.",
};

function sarif(line: number, fingerprint: string): string {
  return JSON.stringify({
    runs: [
      {
        results: [
          {
            ruleId: "javascript/PT",
            level: "error",
            message: { text: "Path traversal" },
            locations: [
              { physicalLocation: { artifactLocation: { uri: "src/server.ts" }, region: { startLine: line } } },
            ],
            fingerprints: { "0": fingerprint, identity: "per-run-id", "snyk/asset/finding/v1": "per-run-id" },
          },
        ],
      },
    ],
  });
}

function finding(overrides: Partial<CodeFinding> = {}): CodeFinding {
  return { ruleId: "javascript/PT", file: "src/server.ts", line: 42, message: "Path traversal", fingerprint: "fp-1", ...overrides };
}

describe("parseCodeFindings", () => {
  it("reads rule, file, line, message and the stable fingerprints[0] hash", () => {
    expect(parseCodeFindings(sarif(42, "fp-1"), 1)).toEqual([
      { ruleId: "javascript/PT", file: "src/server.ts", line: 42, message: "Path traversal", fingerprint: "fp-1" },
    ]);
  });

  it("fails on scanner error exits, empty output and malformed JSON at any exit", () => {
    expect(() => parseCodeFindings(sarif(1, "fp"), 2)).toThrow(/scanner error/);
    expect(() => parseCodeFindings(sarif(1, "fp"), 3)).toThrow(/scanner error/);
    expect(() => parseCodeFindings("", 1)).toThrow(/no JSON output/);
    expect(() => parseCodeFindings("  \n", 0)).toThrow(/no JSON output/);
    expect(() => parseCodeFindings("{broken", 1)).toThrow(/malformed/);
    expect(() => parseCodeFindings("{}", 0)).toThrow(/no SARIF runs/);
  });

  it("accepts a clean exit with an empty results array", () => {
    expect(parseCodeFindings(JSON.stringify({ runs: [{ results: [] }] }), 0)).toEqual([]);
  });
});

describe("parseOssFindings", () => {
  it("keeps only high and critical findings, de-duplicated across projects", () => {
    const raw = JSON.stringify([
      {
        vulnerabilities: [
          { id: "SNYK-1", severity: "high", packageName: "pkg-a", version: "1.0.0" },
          { id: "SNYK-1", severity: "high", packageName: "pkg-a", version: "1.0.0" },
          { id: "SNYK-2", severity: "medium", packageName: "pkg-b", version: "2.0.0" },
          { id: "SNYK-3", severity: "critical", packageName: "pkg-c", version: "3.0.0" },
        ],
      },
      { vulnerabilities: [{ id: "SNYK-4", severity: "low", packageName: "pkg-d", version: "4.0.0" }] },
    ]);
    expect(parseOssFindings(raw, 1)).toEqual([
      { id: "SNYK-1", severity: "high", packageName: "pkg-a", version: "1.0.0" },
      { id: "SNYK-3", severity: "critical", packageName: "pkg-c", version: "3.0.0" },
    ]);
  });

  it("accepts the single-project object shape and a clean empty result", () => {
    expect(parseOssFindings(JSON.stringify({ vulnerabilities: [], ok: true }), 0)).toEqual([]);
    expect(parseOssFindings(JSON.stringify([{ vulnerabilities: [] }]), 0)).toEqual([]);
  });

  it("fails on scanner error exits, empty output and malformed JSON", () => {
    expect(() => parseOssFindings("{}", 3)).toThrow(/scanner error/);
    expect(() => parseOssFindings("", 0)).toThrow(/no JSON output/);
    expect(() => parseOssFindings("<html>err</html>", 1)).toThrow(/malformed/);
  });
});

describe("compareReviewed", () => {
  it("a reviewed finding passes, at any line (the fingerprint, not the line, matches)", () => {
    expect(compareReviewed([finding()], [reviewedRow])).toEqual({ unreviewed: [], stale: [], problems: [] });
    expect(compareReviewed([finding({ line: 987 })], [reviewedRow]).unreviewed).toEqual([]);
  });

  it("one reviewed row covers the same finding emitted twice", () => {
    const result = compareReviewed([finding(), finding({ message: "second emission" })], [reviewedRow]);
    expect(result).toEqual({ unreviewed: [], stale: [], problems: [] });
  });

  it("a new finding is unreviewed", () => {
    const result = compareReviewed([finding({ fingerprint: "fp-new" })], [reviewedRow]);
    expect(result.unreviewed).toHaveLength(1);
    expect(result.stale).toEqual([reviewedRow]);
  });

  it("a stale row matches no finding", () => {
    expect(compareReviewed([], [reviewedRow]).stale).toEqual([reviewedRow]);
  });

  it("a row without a reason is a problem and covers nothing", () => {
    const result = compareReviewed([finding()], [{ ...reviewedRow, reason: " " }]);
    expect(result.problems.join(" ")).toContain("no reason");
    expect(result.unreviewed).toHaveLength(1);
    expect(result.stale).toEqual([]);
  });

  it("rows without rule, file or fingerprint are problems", () => {
    const result = compareReviewed([], [
      { ruleId: "", file: "src/a.ts", fingerprint: "fp", reason: "r" },
      { ruleId: "javascript/PT", file: "", fingerprint: "fp", reason: "r" },
      { ruleId: "javascript/PT", file: "src/a.ts", fingerprint: "", reason: "r" },
    ]);
    expect(result.problems).toHaveLength(3);
  });

  it("duplicate rows for one finding are a problem", () => {
    const result = compareReviewed([finding()], [reviewedRow, { ...reviewedRow }]);
    expect(result.problems.join(" ")).toContain("duplicate reviewed row");
    expect(result.unreviewed).toEqual([]);
  });
});

describe("formatUnreviewed", () => {
  it("prints rule, file, line, message and fingerprint", () => {
    const sample = finding();
    const text = formatUnreviewed(sample);
    expect(text).toContain("javascript/PT");
    expect(text).toContain(`${sample.file}:${sample.line}`);
    expect(text).toContain("Path traversal");
    expect(text).toContain("fp-1");
  });
});

describe("parseReviewedJson", () => {
  it("reads an array of rows and the rule alias", () => {
    const rows = parseReviewedJson(JSON.stringify([{ rule: "javascript/PT", file: "src/a.ts", fingerprint: "fp", reason: "safe" }]));
    expect(rows).toEqual([{ ruleId: "javascript/PT", file: "src/a.ts", fingerprint: "fp", reason: "safe" }]);
  });

  it("reads an object with a findings array", () => {
    const rows = parseReviewedJson(JSON.stringify({ findings: [{ ruleId: "r", file: "f", fingerprint: "fp", reason: "safe" }] }));
    expect(rows).toHaveLength(1);
  });

  it("fails on malformed JSON and on the wrong shape", () => {
    expect(() => parseReviewedJson("{broken")).toThrow(/malformed/);
    expect(() => parseReviewedJson("{}")).toThrow(/findings array/);
  });
});

describe("the committed reviewed list", () => {
  it("every row has a rule, file, fingerprint and reason, with no duplicates", () => {
    const rows = loadReviewed();
    expect(rows.length).toBeGreaterThan(0);
    expect(compareReviewed([], rows).problems).toEqual([]);
  });
});

describe("snykAvailabilityDecision", () => {
  it("runs when the CLI is present and logged in", () => {
    expect(snykAvailabilityDecision({ cliAvailable: true, loggedIn: true, isCI: true })).toEqual({ action: "run" });
    expect(snykAvailabilityDecision({ cliAvailable: true, loggedIn: true, isCI: false })).toEqual({ action: "run" });
  });

  it("missing login in CI fails with a clear sentence", () => {
    const decision = snykAvailabilityDecision({ cliAvailable: true, loggedIn: false, isCI: true });
    expect(decision.action).toBe("fail");
    if (decision.action === "fail") expect(decision.message).toContain("SNYK_TOKEN");
  });

  it("missing CLI in CI fails", () => {
    expect(snykAvailabilityDecision({ cliAvailable: false, loggedIn: false, isCI: true }).action).toBe("fail");
  });

  it("missing login locally prints one SKIPPED line saying to authenticate", () => {
    const decision = snykAvailabilityDecision({ cliAvailable: true, loggedIn: false, isCI: false });
    expect(decision.action).toBe("skip");
    if (decision.action === "skip") {
      expect(decision.line.startsWith("snyk SKIPPED")).toBe(true);
      expect(decision.line).toContain("snyk auth");
      expect(decision.line).not.toContain("\n");
    }
  });

  it("missing CLI locally prints one SKIPPED line saying what to install", () => {
    const decision = snykAvailabilityDecision({ cliAvailable: false, loggedIn: false, isCI: false });
    expect(decision.action).toBe("skip");
    if (decision.action === "skip") expect(decision.line).toContain("install");
  });
});

describe("isSnykInput (pre-push affected inclusion)", () => {
  it("code and package manifests are inputs", () => {
    for (const file of ["packages/x/src/a.ts", "apps/ui-xr/src/main.tsx", "apps/api/package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tools/x.py", "src/a.mjs", "src/styles.css"]) {
      expect(isSnykInput(file), file).toBe(true);
    }
  });

  it("prose and binary assets are not inputs", () => {
    for (const file of ["docs/guide.md", "README.md", "assets/logo.png"]) {
      expect(isSnykInput(file), file).toBe(false);
    }
  });
});

describe("constants and workflow agreement", () => {
  it("the threshold is the high constant (medium later is a one-line change)", () => {
    expect(SNYK_SEVERITY_THRESHOLD).toBe("high");
  });

  it("the org constant matches the snyk workflow env", () => {
    const workflow = readFileSync(join(REPO, ".github/workflows/snyk.yml"), "utf8");
    expect(workflow).toContain(SNYK_ORG);
  });

  it("only the literal true enables the monitor snapshot", () => {
    expect(snykMonitorEnabled("true")).toBe(true);
    expect(snykMonitorEnabled("false")).toBe(false);
    expect(snykMonitorEnabled("1")).toBe(false);
    expect(snykMonitorEnabled(undefined)).toBe(false);
  });
});

describe("commandPath", () => {
  it("takes the first runnable file in an absolute folder and never one in a relative folder", () => {
    const root = mkdtempSync(join(tmpdir(), "command-path-"));
    try {
      const [a, b, c] = ["a", "b", "c"].map((name) => {
        const dir = join(root, name);
        mkdirSync(dir);
        return dir;
      }) as [string, string, string];
      writeFileSync(join(a, "tool"), "not runnable");
      chmodSync(join(a, "tool"), 0o644);
      mkdirSync(join(b, "tool"));
      writeFileSync(join(c, "tool"), "runnable");
      chmodSync(join(c, "tool"), 0o755);
      expect(commandPath("tool", [a, b, c].join(delimiter))).toBe(join(c, "tool"));
      expect(commandPath("tool", ["", ".", relative(process.cwd(), c)].join(delimiter))).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
