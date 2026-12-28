import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { failedTaskOutput, failingTestNames } from "./unit.js";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

describe("failingTestNames", () => {
  it("finds a failed test and its error above other packages' passing output", () => {
    const passing = Array.from({ length: 80 }, (_, i) => `@openclinxr/rest:test:unit:  ✓ src/t${i}.test.ts (3 tests)`);
    const failed = [
      "@openclinxr/xr-pose:test:unit:  FAIL  src/pose.test.ts > keeps the pose",
      "@openclinxr/xr-pose:test:unit: Error: Test timed out in 30000ms.",
    ];
    expect(failingTestNames([...failed, ...passing].join("\n"))).toEqual(failed);
    expect(failingTestNames(passing.join("\n"))).toEqual([]);
  });
});

describe("failedTaskOutput", () => {
  const summary = [" Tasks:    1 successful, 2 total", "Failed:    @openclinxr/db#test:unit"];

  it("prints the failed package's block from a GitHub log, not its neighbours", () => {
    const log = ["::group::@openclinxr/db:test:unit", "could not start the database", "::endgroup::", "::group::@openclinxr/ui:test:unit", "all good", "::endgroup::", ...summary];
    expect(failedTaskOutput(log.join("\n"))).toBe("@openclinxr/db:test:unit:\ncould not start the database");
  });

  it("prints the failed package's prefixed lines from a local log", () => {
    const log = ["@openclinxr/db:test:unit: could not start the database", "@openclinxr/ui:test:unit: all good", ...summary];
    expect(failedTaskOutput(log.join("\n"))).toBe("@openclinxr/db:test:unit:\n@openclinxr/db:test:unit: could not start the database");
    expect(failedTaskOutput("all good")).toBe("");
  });
});

describe("unit plant (public command)", () => {
  it(
    "passes pnpm spine --plant unit when TMPDIR is spelled through a symlink",
    { timeout: 120_000 },
    () => {
      // Short names on purpose: tsx puts its IPC socket under TMPDIR and macOS
      // caps socket paths at 104 bytes, so a deep symlinked TMPDIR would fail
      // in tsx (EINVAL) before the plant itself runs.
      const real = mkdtempSync(join(tmpdir(), "sr-"));
      const linkParent = mkdtempSync(join(tmpdir(), "sl-"));
      const link = join(linkParent, "l");
      try {
        symlinkSync(real, link, "dir");
        // Recursion cannot happen here: the plant runs Vitest with --root set to
        // its own temp dir outside the repo and a filter naming only the planted
        // file, so this test file is never selected by the nested run. Only the
        // symlink spelling of TMPDIR (present on macOS, absent on Linux CI) is
        // exercised, via the public `pnpm spine --plant unit` command.
        const result = spawnSync("pnpm", ["spine", "--plant", "unit"], {
          cwd: REPO_ROOT,
          env: { ...process.env, TMPDIR: link },
          encoding: "utf8",
          timeout: 120_000,
          maxBuffer: 10 * 1024 * 1024,
        });
        const output = `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? `\n${result.error.message}` : ""}`;
        expect(result.status, output).toBe(0);
        expect(output).toContain("plant unit PASS");
      } finally {
        rmSync(link, { force: true });
        rmSync(linkParent, { recursive: true, force: true });
        rmSync(real, { recursive: true, force: true });
      }
    },
  );
});
