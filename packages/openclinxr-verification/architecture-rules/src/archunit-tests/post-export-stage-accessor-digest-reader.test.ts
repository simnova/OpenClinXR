import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { baselineDrift, parseBaselineRows } from "@architecture-rules-lib/source-scan";
import {
  assessDataRow,
  assessReader,
  assessReaderCompares,
  mapProblem,
  nodeDiskFS,
  REASON_EMPTY_MAP,
  resolveDiskRelative,
  type ReaderTraceFS,
} from "@architecture-rules-lib/checks";

/**
 * RI18: the accessor-digest reader guard as a repo rule. The guard itself
 * (assessReader/assessDataRow over reader-trace) lives in
 * @architecture-rules-lib/checks; its fixture counterweights are that
 * part's unit tests. This test runs it over today's tree:
 * post-export-stage-consumers.json rows whose proposed_pin is
 * "accessor-digest", against their reader files on disk.
 *
 * MISLABELLED iff a comparison pairs a LIVE whole-GLB value with a STORED
 * pin. Known cases are shrink-only rows in
 * post-export-stage-accessor-digest-known-cases.txt (one verdict detail per
 * line), compared exactly like the other baselines in this suite.
 */

const REPO = join(import.meta.dirname, "..", "..", "..", "..", "..");
const COMPACT = "packages/openclinxr/factory-station-core/src/post-export-stage-consumers.json";
const KNOWN_CASES = join(import.meta.dirname, "post-export-stage-accessor-digest-known-cases.txt");
const readText = (p: string): string | undefined => nodeDiskFS.readText(p);
const fs: ReaderTraceFS = { readText, resolveRelative: (f, s) => resolveDiskRelative(f, s, readText) };
/** Data (.json) row -> reader .ts file(s). Every accessor-digest .json row must appear here.
 * (2026-12-13 carve: all five rows pointed at deleted readers, so the map is empty;
 * the guard still enforces every remaining accessor-digest row via its own file.) */
const DATA_READERS: Record<string, string[]> = {};

function currentViolations(): string[] {
  const doc = JSON.parse(readFileSync(join(REPO, COMPACT), "utf8")) as { rows?: Array<{ file?: string; field?: string; proposed_pin?: string }> };
  const rows = (doc.rows ?? []).filter((r) => r.proposed_pin === "accessor-digest").map((r) => ({ file: r.file ?? "", field: r.field ?? "" }));
  expect(rows.length, "accessor-digest row count moved").toBeGreaterThan(0);
  const bad: string[] = [];
  for (const row of rows) {
    const mapped = row.file.endsWith(".json") ? DATA_READERS[row.file] : [row.file];
    const verdict = assessDataRow(row.file, row.field, mapped);
    if (verdict.mislabelled) {
      bad.push(verdict.detail);
      continue;
    }
    for (const r of mapped ?? []) {
      const rp = join(REPO, r);
      if (readText(rp) === undefined) {
        bad.push(`UNREADABLE reader: ${r}`);
        continue;
      }
      const readerText = readText(rp) as string;
      if (row.file.endsWith(".json")) {
        const mp = mapProblem(row.file, rp, readerText);
        if (mp !== undefined) {
          bad.push(mp);
          continue;
        }
      }
      const v = assessReader(row.file, row.field, rp, fs);
      if (v.mislabelled) bad.push(v.detail);
    }
  }
  return bad;
}

describe("post-export-stage accessor-digest reader guard (repo rule)", () => {
  it("no live accessor-digest row reader compares a whole GLB sha, beyond the known cases", () => {
    const current = currentViolations();
    const baseline = parseBaselineRows(readFileSync(KNOWN_CASES, "utf8"));
    const { added, stale } = baselineDrift(current, baseline);
    expect(
      added,
      `New accessor-digest violations (LIVE whole-GLB value compared to a stored pin, or an unreadable reader). Fix the reader or the consumers row; a dated known-case row may be added only with a reason in the report.`,
    ).toEqual([]);
    expect(
      stale,
      `Known-case rows that no longer violate — update the baseline in this change so it only shrinks.`,
    ).toEqual([]);
  });

  it("counterweight: a data row mapped to no readers is itself a violation", () => {
    const verdict = assessDataRow("docs/provenance/empty.json", "sha256", []);
    expect(verdict.mislabelled).toBe(true);
    expect(verdict.reason).toBe(REASON_EMPTY_MAP);
  });

  // The every-compare enumeration, moved here from the guard's fixture
  // suite (RI18): assessReaderCompares is published for this rule.
  it("M11 R11 flags every aliased compare", () => {
    const fix = join(REPO, "packages/openclinxr-verification/architecture-rules-lib/checks/src/accessor-digest-reader-guard-fixtures");
    const cs = assessReaderCompares("r11-aliased-apis.ts", "glbSha256", join(fix, "r11-aliased-apis.ts.txt"), fs);
    expect(cs.length).toBe(2);
    expect(cs[0]?.line).toBe(8);
    expect(cs[1]?.line).toBe(10);
    for (const c of cs) expect(c.reason, `R11 line ${c.line}`).toBe("whole-live-GLB value compared to a stored pin");
  });

  it("M11 R13 flags every container-path compare", () => {
    const fix = join(REPO, "packages/openclinxr-verification/architecture-rules-lib/checks/src/accessor-digest-reader-guard-fixtures");
    const cs = assessReaderCompares("r13-container-paths.ts", "glbSha256", join(fix, "r13-container-paths.ts.txt"), fs);
    expect(cs.map((c) => c.line)).toEqual([9, 11, 13]);
    for (const c of cs) expect(c.reason, `R13 line ${c.line}`).toBe("whole-live-GLB value compared to a stored pin");
  });
});
