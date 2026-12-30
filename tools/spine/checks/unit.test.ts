import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import * as lib from "../lib.js";
import { failedTaskOutput, failingTestNames, includedTestFiles, unitCheck, wallClockLimits } from "./unit.js";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

it("waits for other turbo users before starting test:unit", async () => {
  const stop = new Error("stop after observing the turbo command");
  const command = vi.spyOn(lib, "runCmd").mockRejectedValue(stop);
  try {
    const other = lib.withTurboMutex(async () => {
      expect(command).not.toHaveBeenCalled();
    });
    await Promise.all([other, expect(unitCheck.run()).rejects.toBe(stop)]);
    expect(command.mock.calls[0]?.[1].slice(0, 4)).toEqual(["exec", "turbo", "run", "test:unit"]);
  } finally {
    command.mockRestore();
  }
});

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

describe("speed tests stay out of the pull request run", () => {
  it("finds a limit on elapsed real time, written inline or through a variable", () => {
    const limit = (value: string) => `expect(${value}).toBeLessThan(500);`;
    const inline = limit("performance.now() - started");
    const named = limit("Math.abs(tookMs - 1000)");
    expect(wallClockLimits(["const started = performance.now();", inline].join("\n"))).toEqual([inline]);
    expect(wallClockLimits(["const tookMs = Date.now() - started;", named].join("\n"))).toEqual([named]);
  });

  it("allows a lower bound and a limit on a value the code returns", () => {
    const source = ["const tookMs = Date.now() - started;", "expect(tookMs).toBeGreaterThanOrEqual(900);", "expect(clip.durationMs).toBeLessThan(1000);"];
    expect(wallClockLimits(source.join("\n"))).toEqual([]);
  });

  it("does not run perf or stress files", () => {
    expect(includedTestFiles().filter((file) => /\.(perf|stress)\./.test(file))).toEqual([]);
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

describe("failure reports longer than one screen", () => {
  it("shows the end of the run when the failed package's start was cut off", () => {
    const text = failedTaskOutput("last words of the failing page\nFailed:    @openclinxr/db#test:unit");
    expect(text).toContain("start was cut off");
    expect(text).toContain("last words of the failing page");
  });

  it("keeps the first line of a report of 200,000 characters", async () => {
    const result = await lib.runCmd(process.execPath, ["-e", "console.log('::group::first'); console.log('x'.repeat(200000)); process.exitCode = 1"]);
    expect(result.code).toBe(1);
    expect(result.output.startsWith("::group::first")).toBe(true);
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
