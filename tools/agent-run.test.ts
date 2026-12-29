import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const WRAPPER = join(import.meta.dirname, "agent-run.mjs");

/** Runs the wrapper with only these variables and returns what the command received. */
function run(env: Record<string, string>, args: string[]): string {
  const echo = [process.execPath, "-e", "console.log(process.argv.slice(1).join(' '))", "x"];
  const result = spawnSync(process.execPath, [WRAPPER, ...echo, ...args], {
    encoding: "utf8",
    env: { PATH: process.env["PATH"] ?? "", ...env },
  });
  expect(result.stderr).toBe("");
  return result.stdout.trim();
}

describe("agent-run", () => {
  it("leaves the command alone for a person and in CI", () => {
    expect(run({}, ["run", "build"])).toBe("x run build");
    expect(run({ CI: "true", GITHUB_ACTIONS: "true" }, ["run", "build"])).toBe("x run build");
  });

  it.each(["AI_AGENT", "CLAUDECODE", "OPENCODE", "CODEX_THREAD_ID", "CODEX_CI", "GEMINI_CLI"])(
    "shortens the output when %s is set",
    (name) => {
      expect(run({ [name]: "1" }, ["run", "build"])).toBe("x run build --ui=stream --output-logs=errors-only");
    },
  );

  it("keeps a flag the caller chose and stays before the task arguments", () => {
    expect(run({ CLAUDECODE: "1" }, ["run", "test", "--output-logs=full", "--", "--bail"])).toBe(
      "x run test --output-logs=full --ui=stream -- --bail",
    );
  });

  it("obeys the manual switch", () => {
    expect(run({ OPENCLINXR_AGENT_OUTPUT: "1" }, ["run"])).toBe("x run --ui=stream --output-logs=errors-only");
    expect(run({ OPENCLINXR_AGENT_OUTPUT: "0", CLAUDECODE: "1" }, ["run"])).toBe("x run");
  });

  it("passes the exit code on", () => {
    const args = [WRAPPER, process.execPath, "-e", "process.exit(7)", "x"];
    const statuses = ["0", "1"].map((agent) => spawnSync(process.execPath, args, { env: { OPENCLINXR_AGENT_OUTPUT: agent } }).status);
    expect(statuses).toEqual([7, 7]);
  });
});
