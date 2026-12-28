import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "../checks/entrypoint-imports-resolve.js";

/**
 * Cross-package source-contract parity check (IS-91). Kept in architecture-rules because
 * it compares declarations owned by two different packages; moving it into either owning
 * package would create a cross-package fs read.
 */
describe("accepted scene plan field parity (source contract)", () => {
  it("session-state durable record and asset-registry pinned record declare the same fields", () => {
    const declaredFields = (source: string): string[] => {
      const start = source.indexOf("export type DurableAcceptedScenePlanRecord = {");
      const body = source.slice(start);
      const end = body.indexOf("\n};");
      const fields: string[] = [];
      let nested = 0;
      for (const line of body.slice(0, end).split("\n").slice(1)) {
        const trimmed = line.trim();
        if (nested === 0) {
          const match = /^([A-Za-z_$][\w$]*)\??\s*:/u.exec(trimmed);
          if (match?.[1] !== undefined) fields.push(match[1]);
        }
        nested += (line.match(/\{/gu) ?? []).length - (line.match(/\}/gu) ?? []).length;
      }
      return fields.sort();
    };
    const durableFields = declaredFields(
      readFileSync(join(REPO_ROOT, "packages/openclinxr/session-state/src/accepted-scene-plan-mod.ts"), "utf8"),
    );
    const pinnedFields = declaredFields(
      readFileSync(join(REPO_ROOT, "packages/openclinxr/asset-registry/src/accepted-scene-plan-record.ts"), "utf8"),
    );
    expect(durableFields.length).toBeGreaterThanOrEqual(14);
    expect(pinnedFields).toEqual(durableFields);
  });
});
