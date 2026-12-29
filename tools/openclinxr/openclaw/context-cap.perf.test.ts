import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { countCompactionsInFile } from "./context-cap.js";

it("reads a 50 MiB transcript line in under 5 seconds", () => {
  const root = mkdtempSync(join(tmpdir(), "ocxr-count-perf-"));
  try {
    const file = join(root, "t.jsonl");
    writeFileSync(file, `${JSON.stringify({ type: "user", message: { content: "y".repeat(50 * 1024 * 1024) } })}\n`);
    const started = performance.now();
    expect(countCompactionsInFile(file)).toBe(0);
    expect(performance.now() - started).toBeLessThan(5_000);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
