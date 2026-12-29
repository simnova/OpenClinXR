import { describe, expect, it } from "vitest";
import { assertUsableAuditJson, auditRelevantFile } from "./audit.js";

describe("assertUsableAuditJson (the fail-closed gate from the CI audit step)", () => {
  it("rejects empty output at any exit status", () => {
    expect(() => assertUsableAuditJson("", 1)).toThrow(/no JSON output/);
    expect(() => assertUsableAuditJson("  \n", 0)).toThrow(/no JSON output/);
  });

  it("rejects malformed JSON at any exit status", () => {
    expect(() => assertUsableAuditJson("{broken", 1)).toThrow(/malformed/);
    expect(() => assertUsableAuditJson("<html>error</html>", 0)).toThrow(/malformed/);
  });

  it("passes parseable audit JSON through, including a non-zero audit exit (findings are the policy's call)", () => {
    expect(() => assertUsableAuditJson('{"advisories":{}}', 0)).not.toThrow();
    expect(() => assertUsableAuditJson('{"advisories":{"1":{"severity":"high"}}}', 1)).not.toThrow();
  });

  it("names the exit status in the failure", () => {
    expect(() => assertUsableAuditJson("", 7)).toThrow(/exit 7/);
  });
});

describe("auditRelevantFile", () => {
  it("runs for manifests, the lockfile, the workspace file and the policy's own inputs", () => {
    for (const file of [
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "package.json",
      "apps/api/package.json",
      "packages/openclinxr/rest/package.json",
      "tools/openclinxr/evidence/check-security-audit-policy.ts",
      "docs/openclinxr/security-audit-exceptions.md",
    ]) {
      expect(auditRelevantFile(file), file).toBe(true);
    }
  });

  it("does not run for source or docs changes", () => {
    for (const file of ["apps/api/src/index.ts", "packages/openclinxr/rest/src/index.ts", "docs/progress.html", "tools/spine/checks/audit.ts"]) {
      expect(auditRelevantFile(file), file).toBe(false);
    }
  });
});
