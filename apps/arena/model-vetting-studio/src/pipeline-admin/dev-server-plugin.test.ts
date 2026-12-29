import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { containedReportPath } from "./dev-server-plugin.js";

const tempRoots: string[] = [];

function tempRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("containedReportPath (batch-score sourceReportPath guard)", () => {
  it("accepts a relative report path inside the repo root", async () => {
    const repo = tempRoot("mvs-repo-");
    writeFileSync(join(repo, "report.json"), "{}");
    await expect(containedReportPath(repo, "report.json")).resolves.toBe(join(repo, "report.json"));
  });

  it("accepts an absolute path inside the repo root", async () => {
    const repo = tempRoot("mvs-repo-");
    const inside = join(repo, "docs", "report.json");
    mkdirSync(join(repo, "docs"), { recursive: true });
    writeFileSync(inside, "{}");
    await expect(containedReportPath(repo, inside)).resolves.toBe(inside);
  });

  it("refuses a lexical traversal out of the repo root", async () => {
    const repo = tempRoot("mvs-repo-");
    const outside = tempRoot("mvs-outside-");
    writeFileSync(join(outside, "secret.json"), "{}");
    await expect(containedReportPath(repo, join("..", "secret.json"))).resolves.toBeNull();
    await expect(containedReportPath(repo, join(outside, "secret.json"))).resolves.toBeNull();
  });

  it("refuses a symlink inside the repo that points outside it", async () => {
    const repo = tempRoot("mvs-repo-");
    const outside = tempRoot("mvs-outside-");
    const secret = join(outside, "secret.json");
    writeFileSync(secret, "{}");
    symlinkSync(secret, join(repo, "linked.json"));
    await expect(containedReportPath(repo, "linked.json")).resolves.toBeNull();
  });

  it("accepts a symlink inside the repo that stays inside it", async () => {
    const repo = tempRoot("mvs-repo-");
    writeFileSync(join(repo, "real.json"), "{}");
    symlinkSync(join(repo, "real.json"), join(repo, "linked.json"));
    await expect(containedReportPath(repo, "linked.json")).resolves.toBe(join(repo, "linked.json"));
  });
});
