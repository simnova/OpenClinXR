import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkerExportSets, REPO_ROOT } from "./entrypoint-imports-resolve.js";

/**
 * How many names each workspace package publishes, counted across every entry in its
 * `package.json` `exports` map by the TypeScript 7.1 checker (`checkerExportSets`).
 *
 * WHY. Measured 2026-12-17 (surface lane): 1,988 exported names across the package roots
 * (1,842 in the pre-S1 count, which missed `.tsx` subpaths) and about 520 of them had no
 * importer outside their own package. Nothing refused growth, so S2 alone added 122
 * promoted names in one lane and every later lane could add more the same way. A public
 * name is a contract: it must be carried by a consumer outside the package, or by a
 * deliberate ceiling change in the test that reads this count.
 *
 * WHAT IS COUNTED, PRECISELY. For every workspace package (a `package.json` under `apps/`,
 * `apps/arena/`, `packages/cellix/`, `packages/openclinxr/`, `packages/openclinxr/stations/`,
 * `packages/openclinxr/arena/` or `packages/openclinxr-verification/`), each `exports` entry
 * contributes the checker export set of its source file, and entries are summed: the same
 * name published by two subpaths counts twice, because removing it from one subpath is a
 * real surface reduction. The source file is the `openclinxr-source` target when present,
 * else the `types`/`import`/`default` target mapped back from `dist/` to `src/` (`.d.ts`
 * to `.ts`, probing `.tsx`); entries whose target is not a TypeScript source file (JSON,
 * binaries, tsconfig) contribute zero. A package with no `exports` map counts zero.
 *
 * NOT TESTED: names reached only through inference (a consumer of an exported function
 * whose return type is an exported type uses that type implicitly — un-exporting it from
 * an entry does not break inference while its origin module still exports it, and the
 * package build/typecheck gates are what prove that); runtime string references to export
 * names; and `export *` chains are counted exactly as the checker resolves them.
 */

/** Workspace roots that hold packages, mirroring `pnpm-workspace.yaml`. */
const PACKAGE_ROOTS = [
  "apps",
  "apps/arena",
  "packages/cellix",
  "packages/openclinxr",
  "packages/openclinxr/stations",
  "packages/openclinxr/arena",
  "packages/openclinxr-verification",
] as const;

type ExportsEntry = unknown;

function entryTarget(entry: ExportsEntry): string | null {
  if (typeof entry === "string") return entry;
  if (entry !== null && typeof entry === "object") {
    const record = entry as Record<string, unknown>;
    for (const key of ["openclinxr-source", "types", "import", "require", "default"]) {
      const value = record[key];
      if (typeof value === "string") return value;
    }
    // A nested condition object: take the first string leaf in declared order.
    for (const value of Object.values(record)) {
      const nested = entryTarget(value);
      if (nested !== null) return nested;
    }
  }
  return null;
}

function sourceFileFor(dir: string, target: string): string | null {
  const mapped = target.replace(/^\.\/dist\//u, "./src/").replace(/\.d\.ts$/u, ".ts");
  if (!/\.(?:ts|tsx|mts|cts)$/u.test(mapped)) return null;
  const direct = join(dir, mapped);
  if (existsSync(direct)) return direct;
  // `types` points at `.d.ts`; the source may be `.tsx` where the declaration is `.ts`.
  for (const ext of [".tsx", ".mts", ".cts"]) {
    const candidate = mapped.replace(/\.ts$/u, ext);
    if (existsSync(join(dir, candidate))) return join(dir, candidate);
  }
  return null;
}

export type WorkspacePackage = {
  name: string;
  dir: string;
  /** Source file per `exports` entry, in declared order (duplicates kept). */
  entryFiles: string[];
};

export function workspacePackages(repoRoot: string = REPO_ROOT): WorkspacePackage[] {
  const packages: WorkspacePackage[] = [];
  for (const root of PACKAGE_ROOTS) {
    const abs = join(repoRoot, root);
    if (!existsSync(abs)) continue;
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = join(abs, entry.name);
      const manifest = join(dir, "package.json");
      if (!existsSync(manifest)) continue;
      let parsed: { name?: unknown; exports?: Record<string, ExportsEntry> };
      try {
        parsed = JSON.parse(readFileSync(manifest, "utf8")) as typeof parsed;
      } catch {
        continue; // a package.json this check cannot parse is not this check's business
      }
      if (typeof parsed.name !== "string" || parsed.name === "") continue;
      const entryFiles: string[] = [];
      for (const exportsEntry of Object.values(parsed.exports ?? {})) {
        const target = entryTarget(exportsEntry);
        const source = target === null ? null : sourceFileFor(dir, target);
        if (source !== null) entryFiles.push(source);
      }
      packages.push({ name: parsed.name, dir, entryFiles });
    }
  }
  return packages.sort((a, b) => a.name.localeCompare(b.name));
}

/** Exported-name count per package name, summed across its `exports` entries. */
export function packageExportSurface(repoRoot: string = REPO_ROOT): Map<string, number> {
  const packages = workspacePackages(repoRoot);
  const uniqueFiles = [...new Set(packages.flatMap((p) => p.entryFiles))].sort();
  const sets = checkerExportSets(uniqueFiles, repoRoot);
  const surface = new Map<string, number>();
  for (const p of packages) {
    let total = 0;
    for (const file of p.entryFiles) total += sets.get(file)?.size ?? 0;
    surface.set(p.name, total);
  }
  return surface;
}

/**
 * Violations of a per-package ceiling map: a count above its ceiling, or a package absent
 * from the map (a new package must be given a deliberate ceiling before it may publish).
 */
export function exportSurfaceViolations(
  surface: ReadonlyMap<string, number>,
  ceilings: Readonly<Record<string, number>>,
): string[] {
  const violations: string[] = [];
  for (const [name, count] of [...surface.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const ceiling = ceilings[name];
    if (ceiling === undefined) {
      violations.push(`${name}: ${count} exported name(s) but no ceiling in the map — add one deliberately`);
    } else if (count > ceiling) {
      violations.push(`${name}: ${count} exported name(s) exceeds its ceiling of ${ceiling}`);
    }
  }
  return violations;
}
