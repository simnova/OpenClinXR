/**
 * Physics clinical touch — arena palpation page (playwright).
 *
 * IN-SCOPE: the Vite page in apps/arena/physics-clinical-touch runs the
 * palpation scenario live in the browser with the real Rapier adapter at
 * the fixed step; Replay replays the recorded input log and compares every
 * checkpoint checksum; a downloaded run file reopens and replays identical,
 * while a one-character change to a checksum in the file shows a mismatch;
 * "go back to step N" restores a snapshot and continues.
 *
 * OUT-OF-SCOPE: clinical validity, scoring, exam equivalence, production
 * promotion, worn-headset use. The gate panel asserts the opposite: live
 * engine in production is not allowed, baked poses are allowed.
 *
 * The dev server binds 127.0.0.1 on a free port chosen here, and is stopped
 * by the pid this spec started. Screenshots go to
 * $PHYSICS_CLINICAL_TOUCH_SCREENSHOT_DIR (default artifacts/physics-clinical-touch).
 */

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { expect, test } from "../../tools/openclinxr/evidence/lib/slotted-playwright-test.js";

const SPEC_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SPEC_DIR, "../..");
const APP_DIR = path.join(REPO_ROOT, "apps", "arena", "physics-clinical-touch");
const SCREENSHOT_DIR =
  process.env["PHYSICS_CLINICAL_TOUCH_SCREENSHOT_DIR"] ??
  path.join(REPO_ROOT, "artifacts", "physics-clinical-touch");

type JsonRecord = Record<string, unknown>;

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function stopChild(child: ReturnType<typeof spawn> | null): Promise<void> {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 5000);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    child.once("exit", done);
    child.once("error", done);
  });
}

let devServer: ReturnType<typeof spawn> | null = null;
let devServerOutput = "";
let baseUrl = "";

test.describe.configure({ mode: "serial" });
test.setTimeout(300_000);

test.beforeAll(async () => {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}/`;
  const viteBin = path.join(APP_DIR, "node_modules", "vite", "bin", "vite.js");
  devServer = spawn(
    process.execPath,
    [viteBin, "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    { cwd: APP_DIR, env: { ...process.env }, stdio: ["ignore", "pipe", "pipe"] },
  );
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`timed out waiting for vite Local marker\n${devServerOutput.slice(-3000)}`));
    }, 120_000);
    const onData = (chunk: Buffer) => {
      devServerOutput += chunk.toString();
      // Vite colours this line, which puts a colour code between "Local" and the colon.
      if (stripVTControlCharacters(devServerOutput).includes("Local:")) {
        clearTimeout(timer);
        devServer?.stdout?.off("data", onData);
        devServer?.stderr?.off("data", onData);
        resolve();
      }
    };
    devServer?.stdout?.on("data", onData);
    devServer?.stderr?.on("data", onData);
    devServer?.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`vite exited ${String(code)} before Local marker\n${devServerOutput.slice(-3000)}`));
    });
  });
}, 180_000);

test.afterAll(async () => {
  await stopChild(devServer);
});

test("palpation page runs live, replays identical, and flags a changed run file", async ({ page }) => {
  await page.goto(baseUrl);

  // Real Rapier engine loaded in the browser, gates read from the package.
  await expect(page.getByTestId("engine-status"), { timeout: 60_000 }).toContainText("rapier");
  await expect(page.getByTestId("engine-status")).toContainText("initialized: true");
  const gateValues = await page.locator('[data-testid="gate-panel"] dd').allInnerTexts();
  expect(gateValues).toEqual([
    "not allowed",
    "allowed",
    "not allowed",
    "0030, 0031",
    "local",
    "clinical_validity, exam_equivalence, scoring, learner_readiness",
  ]);
  await expect(page.getByTestId("run-status")).toHaveText("ready");

  // Run with a non-default seed and pressure so replay must honour both.
  await page.getByTestId("seed").fill("1234");
  await page.getByTestId("pressure").focus();
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("ArrowRight");
  }
  await expect(page.getByTestId("pressure-value")).toHaveText("1.20×");
  await page.getByTestId("restart-btn").click();
  await page.getByTestId("play-btn").click();
  await expect(page.getByTestId("run-status"), { timeout: 60_000 }).toHaveText("finished");
  await expect(page.getByTestId("recorded-value")).toHaveText("181");
  await expect(page.getByTestId("checkpoint-value")).toHaveText("7");
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, "run-finished.png") });

  // Replay the recorded input log from the start.
  await page.getByTestId("replay-btn").click();
  await expect(page.getByTestId("replay-verdict"), { timeout: 60_000 }).toContainText(
    "Replay identical",
  );
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, "replay-identical.png") });

  // Download the run, then reopen the untouched file.
  const downloadPromise = page.waitForEvent("download");
  await page.getByTestId("download-btn").click();
  const download = await downloadPromise;
  const downloadedPath = path.join(SCREENSHOT_DIR, "physics-touch-run.json");
  await download.saveAs(downloadedPath);
  const runFile = JSON.parse(readFileSync(downloadedPath, "utf8")) as JsonRecord;
  expect(runFile["seed"]).toBe(1234);
  expect(runFile["pressure"]).toBe(1.2);
  expect(runFile["engineId"]).toBe("rapier");
  expect(runFile["engineVersion"]).toMatch(/^\d+\.\d+\.\d+/u);
  const entries = runFile["inputLog"] as JsonRecord;
  expect(Array.isArray(entries["entries"])).toBe(true);
  expect((entries["entries"] as unknown[]).length).toBe(181);
  const checksums = runFile["checksums"] as Array<JsonRecord>;
  expect(checksums.map((c) => c["tick"])).toEqual([0, 30, 60, 90, 120, 150, 180]);

  await page.getByTestId("open-run").setInputFiles(downloadedPath);
  await expect(page.getByTestId("load-verdict"), { timeout: 60_000 }).toContainText(
    "Loaded run identical",
  );

  // Change one checksum character in the file: reopening must show a mismatch.
  const tampered = JSON.parse(readFileSync(downloadedPath, "utf8")) as {
    checksums: Array<{ tick: number; sha256: string }>;
  };
  const firstSha = tampered.checksums[0]!.sha256;
  tampered.checksums[0]!.sha256 = `${firstSha.startsWith("a") ? "b" : "a"}${firstSha.slice(1)}`;
  const tamperedPath = path.join(SCREENSHOT_DIR, "physics-touch-run-tampered.json");
  writeFileSync(tamperedPath, `${JSON.stringify(tampered, null, 2)}\n`, "utf8");
  await page.getByTestId("open-run").setInputFiles(tamperedPath);
  await expect(page.getByTestId("load-verdict"), { timeout: 60_000 }).toContainText("mismatch");
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, "load-mismatch.png") });

  // Go back to a checkpoint snapshot, verify continuation, then step once.
  await page.getByTestId("restore-tick").fill("60");
  await page.getByTestId("restore-btn").click();
  await expect(page.getByTestId("restore-result"), { timeout: 60_000 }).toContainText(
    "post-restore checksums identical",
  );
  await page.getByTestId("step-btn").click();
  await expect(page.getByTestId("tick-value")).toHaveText("61");
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, "restored-step-61.png") });

  // Screenshots are real captures, not blank canvases.
  for (const name of ["run-finished.png", "replay-identical.png", "load-mismatch.png", "restored-step-61.png"]) {
    const size = statSync(path.join(SCREENSHOT_DIR, name)).size;
    expect(size, `${name} should be a non-trivial screenshot`).toBeGreaterThan(5_000);
  }
});
