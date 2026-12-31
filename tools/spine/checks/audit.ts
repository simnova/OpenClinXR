import { spawn } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Check, fail, logMode, REPO, runCmd, tailOf, tmpDir } from "../lib.js";
import { scanWithRetry, unreachableReason } from "../network.js";

/**
 * The CI audit step, moved here so a push runs it too: capture `pnpm audit
 * --json` (stdout only, exactly as the workflow redirected it), fail closed
 * when that output is empty or not JSON, then let the audit policy script
 * decide on blocking findings. The policy script fails closed again on JSON
 * of the wrong shape.
 */
const AUDIT_TIMEOUT_MS = 300_000;

/** Why the audit did not reach the registry, or undefined when it answered. */
export function auditNotReached(run: { stdout: string; stderr: string }): string | undefined {
  try {
    const answer = JSON.parse(run.stdout) as { error?: { code?: unknown; message?: unknown } } | null;
    if (answer?.error === undefined) return undefined;
    return unreachableReason(`${String(answer.error.code)} ${String(answer.error.message)}`);
  } catch {
    return unreachableReason(`${run.stderr}\n${run.stdout}`);
  }
}

/** Empty or malformed audit JSON fails closed; parseable JSON is the policy script's to judge. */
export function assertUsableAuditJson(raw: string, status: number): void {
  if (raw.trim().length === 0) {
    fail(`pnpm audit produced no JSON output (exit ${status}); registry may be unreachable`);
  }
  try {
    JSON.parse(raw);
  } catch {
    fail(`pnpm audit JSON is malformed (exit ${status}); refusing to pass an unchecked audit`);
  }
}

type AuditRun = { code: number; stdout: string; stderr: string };

function killTree(pid: number | undefined): void {
  if (process.platform === "win32" || pid === undefined || pid === process.pid) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone; the close handler settles the promise.
    }
  }
}

/** Capture stdout separately from stderr, as the workflow's redirection did. */
function captureAudit(): Promise<AuditRun> {
  return new Promise((resolve, reject) => {
    const child = spawn("pnpm", ["audit", "--json"], {
      cwd: REPO,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let stdout = "";
    let stderr = "";
    const keep = (target: "stdout" | "stderr") => (chunk: Buffer) => {
      const text = chunk.toString();
      if (target === "stdout") stdout = (stdout + text).slice(-20_000_000);
      else stderr = (stderr + text).slice(-200_000);
    };
    child.stdout?.on("data", keep("stdout"));
    child.stderr?.on("data", keep("stderr"));
    let settled = false;
    const timer = setTimeout(() => {
      killTree(child.pid);
      if (!settled) {
        settled = true;
        reject(new Error(`timed out after ${AUDIT_TIMEOUT_MS}ms: pnpm audit --json\n${stderr.slice(-2000)}`));
      }
    }, AUDIT_TIMEOUT_MS);
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

async function runPolicy(auditJsonPath: string): Promise<{ code: number; output: string }> {
  return runCmd("pnpm", ["security:audit-policy", "--", "--audit-json", auditJsonPath], { timeoutMs: AUDIT_TIMEOUT_MS });
}

export const auditCheck: Check = {
  name: "audit",
  risk: "A high-severity dependency vulnerability ships unreviewed.",
  run: async () => {
    // Never skipped: a new advisory can block an unchanged lockfile, so what changed does not decide this.
    logMode("audit", "full", "advisories change without a commit; always runs");
    const dir = tmpDir("spine-audit-");
    try {
      const audit = await scanWithRetry("pnpm audit", captureAudit, auditNotReached);
      if (audit.stderr.trim().length > 0) console.log(tailOf(audit.stderr, 5));
      assertUsableAuditJson(audit.stdout, audit.code);
      console.log(`  audit: pnpm audit exit ${audit.code} (non-zero when findings exist); the policy script decides blocking high/critical findings`);
      const auditJsonPath = join(dir, "audit.json");
      writeFileSync(auditJsonPath, audit.stdout);
      const policy = await runPolicy(auditJsonPath);
      if (policy.code !== 0) fail(`security audit policy exited ${policy.code}\n${tailOf(policy.output, 30)}`);
      console.log(tailOf(policy.output, 3));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  plant: async () => {
    // (1) Empty output (the registry-unreachable shape) and malformed JSON fail closed,
    // at any audit exit status; parseable JSON passes this gate to the policy script.
    for (const [raw, status, why] of [
      ["", 1, "empty output with a failing exit"],
      ["  \n", 0, "blank output with a clean exit"],
      ["{not json", 1, "malformed JSON"],
      ["<html>registry error</html>", 0, "an HTML error page"],
    ] as const) {
      let caught: string | undefined;
      try {
        assertUsableAuditJson(raw, status);
      } catch (error) {
        caught = error instanceof Error ? error.message : String(error);
      }
      if (caught === undefined) fail(`audit gate accepted ${why}`);
    }
    assertUsableAuditJson('{"advisories":{},"vulnerabilities":{}}', 1);
    assertUsableAuditJson('{"advisories":{"1":{"severity":"high"}}}', 1);

    // (2) Valid JSON of the wrong shape (not pnpm audit output) is refused by the policy script.
    const dir = tmpDir("spine-audit-plant-");
    try {
      const wrongShape = join(dir, "array.json");
      writeFileSync(wrongShape, "[]\n");
      const wrong = await runPolicy(wrongShape);
      if (wrong.code === 0) fail("audit policy accepted a JSON array as audit evidence");

      // (3) A planted high-severity finding with no recorded exception blocks.
      const blocking = join(dir, "blocking.json");
      writeFileSync(
        blocking,
        JSON.stringify({
          advisories: {
            planted: {
              id: 1,
              severity: "high",
              module_name: "planted-audit-package",
              vulnerable_versions: "<1.0.0",
              patched_versions: ">=1.0.0",
              url: "https://github.com/advisories/GHSA-planted-0001",
            },
          },
          vulnerabilities: {},
        }),
      );
      const blocked = await runPolicy(blocking);
      if (blocked.code === 0) fail("audit policy accepted a planted high-severity finding");
      if (!blocked.output.includes("planted-audit-package")) {
        fail(`audit policy failed for the wrong reason (expected the planted package named)\n${tailOf(blocked.output, 20)}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
};
