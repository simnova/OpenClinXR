/**
 * G1: write-back against a tmp copy of the REAL ob-preeclampsia.ts read from
 * git (never a hand fixture, never editing a case file in place).
 *
 * Branches: the displayName positional argument of the actor() call, and
 * (since dcb28bb4a authored Aisha's phenotype block) a /phenotype field.
 */
import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

import { planCaseParam, readCaseValue, unifiedDiff, writeCaseParam, WriteBackError } from "./write-back.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const ACTOR_ID = "patient_aisha_khan_v1";
/** Authored as a bare actor("id", ...) call: the displayName positional branch. */
const BARE_ACTOR_ID = "partner_omar_khan_v1";

function tmpCopyFromGit(): { file: string; original: string } {
  const original = execSync(
    "git show HEAD:packages/openclinxr/scenario-fixtures/src/ob-preeclampsia.ts",
    { cwd: REPO_ROOT, encoding: "utf8" },
  ) as string;
  const dir = mkdtempSync(join(tmpdir(), "rg-writeback-"));
  const file = join(dir, "ob-preeclampsia.ts");
  writeFileSync(file, original);
  return { file, original };
}

describe("write-back on the real ob-preeclampsia.ts", () => {
  it("replaces one displayName line, preserving comments and parseability", () => {
    const { file, original } = tmpCopyFromGit();
    const before = readCaseValue(original, BARE_ACTOR_ID, "/displayName");
    expect(typeof before).toBe("string");

    const value = `${String(before)} (edited)`;
    const res = writeCaseParam({ sourceFile: file, actorId: BARE_ACTOR_ID, pointer: "/displayName", value });
    expect(res).toEqual({ file, pointer: "/displayName" });

    const after = readFileSync(file, "utf8");
    // (a) the re-read value changed
    expect(readCaseValue(after, BARE_ACTOR_ID, "/displayName")).toBe(value);
    // (b) the diff is exactly one line changed (whole-file reformat fails)
    const beforeLines = original.split("\n");
    const afterLines = after.split("\n");
    expect(afterLines.length).toBe(beforeLines.length);
    expect(beforeLines.filter((l, i) => l !== afterLines[i])).toHaveLength(1);
    // (c) every `//` comment line count is unchanged
    const commentLines = (s: string): number => s.split("\n").filter((l) => l.includes("//")).length;
    expect(commentLines(after)).toBe(commentLines(original));
    // (d) tsc-parse of the result has no syntax diagnostics
    const sf = ts.createSourceFile("ob-preeclampsia.ts", after, ts.ScriptTarget.Latest, true);
    expect(sf.parseDiagnostics).toHaveLength(0);
  });

  it("writes Aisha's phenotype field as one changed line", () => {
    const { file, original } = tmpCopyFromGit();
    expect(readCaseValue(original, ACTOR_ID, "/phenotype/height_cm")).toBe(166);
    writeCaseParam({ sourceFile: file, actorId: ACTOR_ID, pointer: "/phenotype/height_cm", value: 170 });
    const after = readFileSync(file, "utf8");
    expect(readCaseValue(after, ACTOR_ID, "/phenotype/height_cm")).toBe(170);
    const beforeLines = original.split("\n");
    expect(beforeLines.filter((l, i) => l !== after.split("\n")[i])).toHaveLength(1);
    expect(ts.createSourceFile("ob-preeclampsia.ts", after, ts.ScriptTarget.Latest, true).parseDiagnostics).toHaveLength(0);
  });

  it("refuses a pointer through a property the case does not author", () => {
    const { file, original } = tmpCopyFromGit();
    let err: unknown;
    try {
      writeCaseParam({ sourceFile: file, actorId: ACTOR_ID, pointer: "/wardrobe/upper", value: "x" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(WriteBackError);
    expect((err as WriteBackError).status).toBe(400);
    // File untouched by the refused write.
    expect(readFileSync(file, "utf8")).toBe(original);
  });
});

describe("case write plans", () => {
  it("shares byte-identical output with the writer and never touches disk while planning", () => {
    const dir = mkdtempSync(join(tmpdir(), "rg-plan-"));
    const file = join(dir, "aisha.ts");
    const source = `const patient = {\n  ...actor("patient_aisha_khan_v1", "patient"),\n  phenotype: {\n    eye_color: "brown",\n    hair_color: "black",\n  },\n};\n`;
    writeFileSync(file, source);
    const beforeStat = statSync(file);
    const plan = planCaseParam({
      sourceFile: file,
      actorId: ACTOR_ID,
      pointer: "/phenotype/eye_color",
      value: "green",
    });
    expect(readFileSync(file, "utf8")).toBe(source);
    expect(statSync(file).mtimeMs).toBe(beforeStat.mtimeMs);
    expect(plan.before).toBe("brown");
    expect(plan.after).toBe("green");
    writeCaseParam({ sourceFile: file, actorId: ACTOR_ID, pointer: "/phenotype/eye_color", value: "green" });
    expect(readFileSync(file, "utf8")).toBe(plan.newText);
    const diff = unifiedDiff(file, plan.oldText, plan.newText);
    expect(diff).toContain("--- a/");
    expect(diff).toContain("+++ b/");
    expect(diff.split("\n").filter((line) => line.startsWith("-") && !line.startsWith("---"))).toHaveLength(1);
    expect(diff.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++"))).toHaveLength(1);
  });
});
