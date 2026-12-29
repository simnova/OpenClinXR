import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assertUsableAuditJson } from "./audit.js";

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

describe("auditCheck", () => {
  it("never decides from the changed files, so no pull request skips it", () => {
    const source = readFileSync(new URL("./audit.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/affectedContext|"skipped"/);
  });
});
