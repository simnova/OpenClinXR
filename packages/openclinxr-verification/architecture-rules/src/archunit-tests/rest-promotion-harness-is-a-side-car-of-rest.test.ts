import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "../checks/entrypoint-imports-resolve.js";

/**
 * The scenario-promotion harness is a VERIFICATION side-car of `@openclinxr/rest`, not part of
 * rest's public surface (surface S4, split by cohesion).
 *
 * WHY. `scenario-promotion-io.ts`, `scenario-promotion-path.ts`, `scenario-promotion-baseline.ts`
 * and `promotion-io-validation.ts` in rest measured 756 src lines and 12 exported names whose
 * only consumers are `apps/api` proof tests/scripts (in-process dispatcher, promotion-path
 * inspector, bank-baseline measurement, pre-fix artifact writer — each file's header describes
 * itself as harness/proof/baseline "moved from apps/api composition root"). No rest route or
 * product file imported them: the sole inbound edge was rest's own `index.ts` re-export
 * (Phase A in the S4 store: inbound non-entry = 0). Verification that only exercises a core
 * package belongs in a package that depends on the core, so core can change without carrying
 * the harness in its surface — the reverse dependency (rest → harness) would reintroduce it.
 *
 * WHAT IS CHECKED, PRECISELY. (1) `@openclinxr/rest-promotion-harness` exists in the workspace
 * with an `openclinxr-source` root entry exporting the 12 moved names. (2) Its sources import
 * rest only through rest's `exports` map: no relative specifier resolves into
 * `packages/openclinxr/rest/`, and every `@openclinxr/rest…` bare specifier is a declared
 * exports key of rest. (3) Rest does not depend on the harness: not in rest's manifest
 * dependencies (any field), not in rest's tsconfig references, and no rest source/test file
 * imports the harness name — together with (2) that is the no-cycle clause for the pair.
 * (4) Rest's root index no longer exports the moved modules.
 *
 * PROBED 2026-12-18 (S4). RED before the move: clause (1) failed with the package missing.
 * Destructive probe after GREEN: planted a relative import of a rest internal into the harness
 * (`../../rest/src/scenario-review-promotion.js`) — clause (2) failed naming the file/specifier;
 * reverted, green again. See RESULT.md in the S4 store for the diff.
 *
 * NOT TESTED: transitive cycles through third packages (only the rest↔harness pair is this
 * split's boundary), `paths`-alias imports, and runtime string specifiers.
 */

const HARNESS = "@openclinxr/rest-promotion-harness";
const HARNESS_DIR = join(REPO_ROOT, "packages/openclinxr/rest-promotion-harness");
const REST_DIR = join(REPO_ROOT, "packages/openclinxr/rest");
const MOVED_NAMES = [
  "CONTROL_SCENARIO_ID",
  "HonoLikeApp",
  "LearnerScenarioResolver",
  "PRE_FIX_ARTIFACT_RELATIVE_PATH",
  "PROMOTED_SCENARIO_ID",
  "PROMOTION_IN_PROCESS_ORIGIN",
  "PROMOTION_REVIEW_GATES",
  "createInProcessDispatcher",
  "inspectScenarioPromotionPath",
  "inspectStageZeroStaysBlocking",
  "measureBankBaseline",
  "writePreFixArtifact",
] as const;
const SPECIFIER = /(?:\bfrom\s+|\bimport\s*\(?\s*)["']([^"']+)["']/gu;
const SKIP = new Set(["node_modules", "dist"]);

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

function specifiersOf(file: string): string[] {
  return [...readFileSync(file, "utf8").matchAll(SPECIFIER)].map((m) => m[1] ?? "");
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

describe("rest-promotion-harness is a verification side-car of rest", () => {
  it("exists in the workspace with an openclinxr-source root entry exporting the moved names", () => {
    const manifestPath = join(HARNESS_DIR, "package.json");
    expect(existsSync(manifestPath), `${HARNESS_DIR} is missing — the side-car package does not exist`).toBe(true);
    const manifest = readJson(manifestPath);
    expect(manifest["name"]).toBe(HARNESS);
    const exportsMap = manifest["exports"] as Record<string, Record<string, unknown>> | undefined;
    expect(exportsMap?.["."]?.["openclinxr-source"]).toBe("./src/index.ts");
    const index = readFileSync(join(HARNESS_DIR, "src/index.ts"), "utf8");
    for (const name of MOVED_NAMES) {
      expect(index, `harness index does not export ${name}`).toContain(name);
    }
  });

  it("imports rest only through rest's exports map, never rest internals by relative path", () => {
    const restExports = Object.keys(
      (readJson(join(REST_DIR, "package.json"))["exports"] ?? {}) as Record<string, unknown>,
    );
    const violations: string[] = [];
    for (const file of sourceFiles(join(HARNESS_DIR, "src"))) {
      for (const specifier of specifiersOf(file)) {
        const rel = relative(REPO_ROOT, file);
        if (specifier.startsWith(".")) {
          const target = resolve(dirname(file), specifier);
          if (target === REST_DIR || target.startsWith(REST_DIR + "/")) {
            violations.push(`${rel} -> ${specifier} (rest internal by relative path)`);
          }
        } else if (specifier === "@openclinxr/rest" || specifier.startsWith("@openclinxr/rest/")) {
          const key = specifier === "@openclinxr/rest" ? "." : `./${specifier.slice("@openclinxr/rest/".length)}`;
          if (!restExports.includes(key)) {
            violations.push(`${rel} -> ${specifier} (not a rest exports-map key)`);
          }
        }
      }
    }
    expect(violations, violations.join("\n")).toEqual([]);
  });

  it("rest does not depend on the harness in its manifest, tsconfig references, or sources", () => {
    const manifest = readJson(join(REST_DIR, "package.json"));
    for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const) {
      const deps = (manifest[field] ?? {}) as Record<string, unknown>;
      expect(Object.hasOwn(deps, HARNESS), `rest package.json ${field} must not list ${HARNESS}`).toBe(false);
    }
    const tsconfig = readJson(join(REST_DIR, "tsconfig.json"));
    expect(JSON.stringify(tsconfig["references"] ?? []), "rest tsconfig must not reference the harness").not.toContain(
      "rest-promotion-harness",
    );
    const importers = sourceFiles(join(REST_DIR, "src")).filter((file) =>
      specifiersOf(file).some((s) => s === HARNESS || s.startsWith(`${HARNESS}/`)),
    );
    expect(
      importers.map((f) => relative(REPO_ROOT, f)),
      "rest sources/tests must not import the harness (that would invert the side-car)",
    ).toEqual([]);
  });

  it("rest's root index no longer exports the moved harness modules", () => {
    const index = readFileSync(join(REST_DIR, "src/index.ts"), "utf8");
    expect(index).not.toContain("scenario-promotion-io");
    expect(index).not.toContain("scenario-promotion-path");
    expect(index).not.toContain("scenario-promotion-baseline");
  });
});
