import { existsSync, readFileSync, readdirSync, statSync, type Dirent } from "node:fs";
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
 * (4) Rest's root index no longer exports the moved modules. (5, S7) The API production
 * entry's static import graph — server entries plus `apps/api/src/app.ts`, following
 * relative and workspace (`openclinxr-source`) imports and excluding `*.test.ts` — does
 * not reach the harness: only promotion proof/test code may load it, so a route needing
 * only `repoRoot` must take that from a harness-free module, never the harness bridge.
 *
 * PROBED 2026-12-18 (S4). RED before the move: clause (1) failed with the package missing.
 * Destructive probe after GREEN: planted a relative import of a rest internal into the harness
 * (`../../rest/src/scenario-review-promotion.js`) — clause (2) failed naming the file/specifier;
 * reverted, green again. See RESULT.md in the S4 store for the diff.
 *
 * PROBED 2026-12-18 (S7). RED before the fix: clause (5) named
 * `apps/api/src/app.ts -> apps/api/src/scenario-promotion-bridge.ts ->
 * @openclinxr/rest-promotion-harness`. Destructive probe after GREEN: re-added the
 * bridge import to `app.ts` — clause (5) failed naming the same chain; reverted
 * (byte-identical to the intended file), green again. See RESULT.md in the S7 store.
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

const API_DIR = join(REPO_ROOT, "apps/api");

function isTestFile(file: string): boolean {
  return /\.test\.tsx?$/.test(file);
}

function resolveAsSourceFile(base: string): string | undefined {
  const candidates = [
    base,
    base.replace(/\.(?:js|mjs|cjs)$/u, ".ts"),
    base.replace(/\.(?:js|mjs|cjs)$/u, ".tsx"),
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ];
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Try the next candidate spelling.
    }
  }
  return undefined;
}

function workspacePackageDirs(): Map<string, string> {
  const byName = new Map<string, string>();
  const visit = (dir: string, depth: number): void => {
    if (depth > 4) return;
    const manifestPath = join(dir, "package.json");
    if (existsSync(manifestPath)) {
      try {
        const name = readJson(manifestPath)["name"];
        if (typeof name === "string" && !byName.has(name)) byName.set(name, dir);
      } catch {
        // A malformed manifest elsewhere in the tree is not this clause's concern.
      }
    }
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP.has(entry.name) || entry.name.startsWith(".")) continue;
      visit(join(dir, entry.name), depth + 1);
    }
  };
  visit(REPO_ROOT, 0);
  return byName;
}

function exportsTarget(pkgDir: string, key: string): string | undefined {
  let manifest: Record<string, unknown>;
  try {
    manifest = readJson(join(pkgDir, "package.json"));
  } catch {
    return undefined;
  }
  const exportsField = manifest["exports"];
  let entry: unknown;
  if (typeof exportsField === "string" && key === ".") {
    entry = exportsField;
  } else if (exportsField !== null && typeof exportsField === "object") {
    const map = exportsField as Record<string, unknown>;
    entry = map[key];
    if (entry === undefined) {
      for (const [pattern, value] of Object.entries(map)) {
        if (!pattern.includes("*")) continue;
        const [prefix, suffix] = pattern.split("*") as [string, string];
        if (key.startsWith(prefix) && key.endsWith(suffix)) {
          entry = typeof value === "string" ? value.replace("*", key.slice(prefix.length, key.length - suffix.length)) : value;
          break;
        }
      }
    }
  }
  if (typeof entry === "string") return entry.endsWith(".d.ts") ? undefined : entry;
  if (entry !== null && typeof entry === "object") {
    const conditions = entry as Record<string, unknown>;
    for (const condition of ["openclinxr-source", "import", "default", "module"] as const) {
      const value = conditions[condition];
      if (typeof value === "string") return value.endsWith(".d.ts") ? undefined : value;
    }
  }
  return undefined;
}

function resolveSpecifier(
  fromFile: string,
  specifier: string,
  pkgDirs: Map<string, string>,
): string | undefined {
  if (specifier.startsWith(".")) {
    return resolveAsSourceFile(resolve(dirname(fromFile), specifier));
  }
  const parts = specifier.split("/");
  const scoped = specifier.startsWith("@");
  const nameParts = scoped ? 2 : 1;
  const pkgName = parts.slice(0, nameParts).join("/");
  const pkgDir = pkgDirs.get(pkgName);
  if (!pkgDir) return undefined;
  const rest = parts.slice(nameParts);
  const key = rest.length > 0 ? `./${rest.join("/")}` : ".";
  const target = exportsTarget(pkgDir, key);
  if (target !== undefined) {
    const resolved = resolveAsSourceFile(resolve(pkgDir, target));
    // Built output is a leaf: the clause follows the source graph, not dist bundles.
    if (resolved && !resolved.startsWith(`${join(pkgDir, "dist")}/`)) return resolved;
    return undefined;
  }
  if (key === ".") {
    return resolveAsSourceFile(join(pkgDir, "src/index.ts")) ?? resolveAsSourceFile(join(pkgDir, "index.ts"));
  }
  return resolveAsSourceFile(join(pkgDir, "src", ...rest));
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

  it("api production entry does not reach the harness in its static import graph", () => {
    const entries = [
      join(API_DIR, "src/server.ts"),
      join(API_DIR, "src/bun-server.ts"),
      join(API_DIR, "src/app.ts"),
    ].filter((file) => existsSync(file));
    const pkgDirs = workspacePackageDirs();
    const parent = new Map<string, string | undefined>();
    const queue: string[] = [];
    for (const entry of entries) {
      if (!parent.has(entry)) {
        parent.set(entry, undefined);
        queue.push(entry);
      }
    }
    const violations: string[] = [];
    for (let index = 0; index < queue.length; index += 1) {
      const file = queue[index] as string;
      for (const specifier of specifiersOf(file)) {
        if (specifier === HARNESS || specifier.startsWith(`${HARNESS}/`)) {
          const chain: string[] = [];
          let current: string | undefined = file;
          while (current !== undefined) {
            chain.unshift(relative(REPO_ROOT, current));
            current = parent.get(current);
          }
          violations.push(`${chain.join(" -> ")} -> ${specifier}`);
          continue;
        }
        const resolved = resolveSpecifier(file, specifier, pkgDirs);
        if (resolved && !isTestFile(resolved) && !parent.has(resolved)) {
          parent.set(resolved, file);
          queue.push(resolved);
        }
      }
    }
    expect(
      violations,
      `api production import graph must not reach ${HARNESS} (visited ${parent.size} files):\n${violations.join("\n")}`,
    ).toEqual([]);
  });

  it("rest's root index no longer exports the moved harness modules", () => {
    const index = readFileSync(join(REST_DIR, "src/index.ts"), "utf8");
    expect(index).not.toContain("scenario-promotion-io");
    expect(index).not.toContain("scenario-promotion-path");
    expect(index).not.toContain("scenario-promotion-baseline");
  });
});
