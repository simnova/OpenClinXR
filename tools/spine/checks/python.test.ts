import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runAll } from "./python.js";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** A python file that records its pid, then hangs far longer than any test timeout. */
function hangingFile(dir: string, name: string, pidName: string): string {
  writeFileSync(
    join(dir, name),
    [
      "import os, time",
      "from pathlib import Path",
      `Path(${JSON.stringify(pidName)}).write_text(str(os.getpid()))`,
      "time.sleep(60)",
      "",
    ].join("\n"),
  );
  return name;
}

describe("python runAll", () => {
  const dirs: string[] = [];
  const tempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "spine-python-runall-"));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      for (const name of ["a.pid", "b.pid"]) {
        const pidFile = join(dir, name);
        if (existsSync(pidFile)) {
          try {
            process.kill(Number(readFileSync(pidFile, "utf8").trim()), "SIGKILL");
          } catch {
            // Already gone.
          }
        }
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs files to completion (sorted) with PYTHONUNBUFFERED=1 in the subprocess env", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "b_env_test.py"), "import os\nprint('unbuffered=' + str(os.environ.get('PYTHONUNBUFFERED')))\n");
    writeFileSync(join(dir, "a_ok_test.py"), "print('ok-a')\n");
    const results = await runAll(["python3"], ["b_env_test.py", "a_ok_test.py"], dir, { timeoutMs: 10_000 });
    expect(results.map((r) => r.path)).toEqual(["a_ok_test.py", "b_env_test.py"]);
    expect(results.map((r) => r.code)).toEqual([0, 0]);
    expect(results[1]?.output).toContain("unbuffered=1");
  });

  it.skipIf(process.platform === "win32")(
    "on a file timeout, stops siblings starting new files, terminates in-flight siblings, and still fails",
    async () => {
      const dir = tempDir();
      const a = hangingFile(dir, "a_hang_test.py", "a.pid");
      const b = hangingFile(dir, "b_hang_test.py", "b.pid");
      writeFileSync(join(dir, "c_never_test.py"), "from pathlib import Path\nPath('c-started').write_text('started')\n");
      const started = Date.now();
      await expect(runAll(["python3"], [a, b, "c_never_test.py"], dir, { timeoutMs: 3_000, concurrency: 2 })).rejects.toThrow(
        /timed out after 3000ms/,
      );
      // The whole runAll settled around the timeout, not around the 60 s sleeps.
      expect(Date.now() - started).toBeLessThan(15_000);
      // The third file was never started by a sibling loop.
      await sleep(300);
      expect(existsSync(join(dir, "c-started"))).toBe(false);
      // Both in-flight python processes are gone.
      for (const name of ["a.pid", "b.pid"]) {
        const pid = Number(readFileSync(join(dir, name), "utf8").trim());
        const deadline = Date.now() + 3_000;
        while (pidAlive(pid) && Date.now() < deadline) await sleep(50);
        expect(pidAlive(pid), `${name} pid=${pid}`).toBe(false);
      }
    },
    20_000,
  );
});
