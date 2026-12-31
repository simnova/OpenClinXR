import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runProgram } from "../safety/run-program.js";
import { scanStaged, verdictOf } from "./staged-secrets.js";
import { gitEnvWithoutInheritedRepoVars } from "./worktree-base-freshness.js";

describe("staged secrets", () => {
  let repo = "";
  let indexFile: string | undefined;
  const git = (...args: string[]): string => runProgram("git", args, { cwd: repo, env: gitEnvWithoutInheritedRepoVars() });

  beforeEach(() => {
    // A commit hook exports its own index; the scan would read that one instead of this repository's.
    indexFile = process.env.GIT_INDEX_FILE;
    delete process.env.GIT_INDEX_FILE;
    repo = mkdtempSync(join(tmpdir(), "staged-secrets-"));
    git("init", "-q", "-b", "main");
  });
  afterEach(() => {
    if (indexFile !== undefined) process.env.GIT_INDEX_FILE = indexFile;
    rmSync(repo, { recursive: true, force: true });
  });

  it("scans what is staged, even after the file on disk was cleaned", () => {
    writeFileSync(join(repo, "köy file.ts"), "staged text\n");
    git("add", ".");
    writeFileSync(join(repo, "köy file.ts"), "cleaned\n");
    const seen: string[] = [];
    const result = scanStaged(repo, (files, cwd) => {
      seen.push(...files.map((file) => readFileSync(join(cwd, file), "utf8")));
      return { status: 51, output: "found" };
    });
    expect(seen).toEqual(["staged text\n"]);
    expect(result).toEqual({ status: 51, output: "found", files: 1 });
  });

  it("scans every file of a large commit and reports a secret in the last batch", () => {
    for (let n = 0; n < 401; n += 1) writeFileSync(join(repo, `f${n}.txt`), "x\n");
    git("add", ".");
    const batches: number[] = [];
    const result = scanStaged(repo, (files) => {
      batches.push(files.length);
      return { status: files.length === 1 ? 51 : 0, output: "" };
    });
    expect(batches).toEqual([400, 1]);
    expect(result.status).toBe(51);
  });

  it("does not start a scan for a commit that adds nothing", () => {
    expect(scanStaged(repo, () => ({ status: 51, output: "" }))).toEqual({ status: 0, output: "", files: 0 });
  });

  it("tells a finding, a missing sign-in and a failed scan apart", () => {
    expect(verdictOf({ status: 0, output: "" })).toBe("clean");
    expect(verdictOf({ status: 51, output: "" })).toBe("secrets");
    expect(verdictOf({ status: 1, output: "❌ Not authenticated." })).toBe("not-signed-in");
    expect(verdictOf({ status: 1, output: "Scan timed out after 60000ms" })).toBe("broken");
  });
});
