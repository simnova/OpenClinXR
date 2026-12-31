import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { checkerExportSets, REPO_ROOT } from "./entrypoint-imports-resolve.js";
import { withLibRoots } from "./owner-lib-packages.js";

/**
 * How many names each workspace package publishes, counted across every entry in its
 * `package.json` `exports` map by the TypeScript 7.1 checker (`checkerExportSets`).
 *
 * WHY. Measured 2026-12-17 (surface lane): 1,988 exported names across the package roots
 * (1,842 in the pre-S1 count, which missed `.tsx` subpaths) and about 520 of them had no
 * importer outside their own package. Nothing refused growth, so S2 alone added 122
 * promoted names in one lane and every later lane could add more the same way. A public
 * name is a contract: it must be carried by a consumer outside the package, or by a
 * deliberate ceiling change in that package's own `export-ceiling.json` (feature-owned:
 * parallel lanes touching different packages no longer collide in one centralized map).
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
 *
 * ONE ENTRY PER NAME (surface S8, 2026-12-18). The ceiling above sums entries, so the same
 * name published by two entries counts twice — but nothing refused the duplication itself.
 * Measured from each package's `public-api.json` (55 names) and again from this checker
 * (61 names; `public-api.json` is stale — see the S8 RESULT): two import paths for one name
 * let consumers bind whichever entry they found first, so neither entry can be narrowed
 * later. `duplicateExportedNames` below refuses every name a package publishes from more
 * than one `exports` entry. `@openclinxr/xr-scene` is exempt (dated 2026-12-18): that
 * package belongs to the hair lane, which S8 must not touch; it measured zero duplicates
 * when the exemption was added, and the exemption exists so that lane is never blocked here.
 */

/** Workspace roots that hold packages, mirroring `pnpm-workspace.yaml`; `<owner>-lib` folders are added when scanning. */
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
  /** `exports` key (`.` or `./subpath`) beside its source file, in declared order. */
  entries: { key: string; file: string }[];
};

export function workspacePackages(repoRoot: string = REPO_ROOT): WorkspacePackage[] {
  const packages: WorkspacePackage[] = [];
  for (const root of withLibRoots(repoRoot, PACKAGE_ROOTS)) {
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
      const entries: { key: string; file: string }[] = [];
      for (const [key, exportsEntry] of Object.entries(parsed.exports ?? {})) {
        const target = entryTarget(exportsEntry);
        const source = target === null ? null : sourceFileFor(dir, target);
        if (source !== null) {
          entryFiles.push(source);
          entries.push({ key, file: source });
        }
      }
      packages.push({ name: parsed.name, dir, entryFiles, entries });
    }
  }
  return packages.sort((a, b) => a.name.localeCompare(b.name));
}

/** Exported-name count per package name, summed across its `exports` entries. */
export function packageExportSurface(repoRoot: string = REPO_ROOT): Map<string, number> {
  const packages = workspacePackages(repoRoot);
  const uniqueFiles = [...new Set(packages.flatMap((p) => p.entryFiles))].sort((a, b) => Number(a > b) - Number(a < b));
  const sets = checkerExportSets(uniqueFiles, repoRoot);
  const surface = new Map<string, number>();
  for (const p of packages) {
    let total = 0;
    for (const file of p.entryFiles) total += sets.get(file)?.size ?? 0;
    surface.set(p.name, total);
  }
  return surface;
}

export type ExportCeilingParseResult = {
  ceiling?: number;
  errors: string[];
};

/**
 * Parse one package-owned `export-ceiling.json` (`{ "ceiling": <number>, "notes": "<rationale>" }`).
 * Pure, so malformed/negative fixtures are testable without touching the workspace. Every
 * problem is reported with the package name; a valid file yields exactly one ceiling.
 */
export function parseExportCeiling(raw: string, packageName: string): ExportCeilingParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      errors: [
        `${packageName}: export-ceiling.json is malformed JSON — fix it to { "ceiling": <non-negative integer>, "notes": "<rationale>" }`,
      ],
    };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      errors: [
        `${packageName}: export-ceiling.json must be an object { "ceiling": <non-negative integer>, "notes": "<rationale>" }`,
      ],
    };
  }
  const record = parsed as Record<string, unknown>;
  const errors: string[] = [];
  const ceiling = record["ceiling"];
  if (typeof ceiling !== "number" || !Number.isInteger(ceiling) || ceiling < 0) {
    errors.push(
      `${packageName}: export-ceiling.json "ceiling" must be a non-negative integer — got ${JSON.stringify(ceiling)}`,
    );
  }
  if (typeof record["notes"] !== "string") {
    errors.push(
      `${packageName}: export-ceiling.json "notes" must be a string rationale — got ${JSON.stringify(record["notes"])}`,
    );
  }
  return errors.length === 0 ? { ceiling: ceiling as number, errors } : { errors };
}

/**
 * Every workspace package's ceiling, loaded from the `export-ceiling.json` beside its
 * `package.json`. A missing or invalid file is an error (never silently uncapped or
 * assumed zero), so a new package must be given a deliberate ceiling before it may publish.
 */
export function loadExportCeilings(repoRoot: string = REPO_ROOT): {
  ceilings: Record<string, number>;
  errors: string[];
} {
  const ceilings: Record<string, number> = {};
  const errors: string[] = [];
  for (const pkg of workspacePackages(repoRoot)) {
    const file = join(pkg.dir, "export-ceiling.json");
    if (!existsSync(file)) {
      errors.push(
        `${pkg.name}: missing export-ceiling.json (${relative(repoRoot, file)}) — add one deliberately with a non-negative integer ceiling`,
      );
      continue;
    }
    const parsed = parseExportCeiling(readFileSync(file, "utf8"), pkg.name);
    if (parsed.errors.length > 0) {
      errors.push(...parsed.errors.map((e) => e.replace(pkg.name, `${pkg.name} (${relative(repoRoot, file)})`)));
    } else if (parsed.ceiling !== undefined) {
      ceilings[pkg.name] = parsed.ceiling;
    }
  }
  return { ceilings, errors };
}

/**
 * Violations of a per-package ceiling map: a count above its ceiling, or a package with
 * no ceiling loaded from its `export-ceiling.json` (see `loadExportCeilings`).
 */
export function exportSurfaceViolations(
  surface: ReadonlyMap<string, number>,
  ceilings: Readonly<Record<string, number>>,
): string[] {
  const violations: string[] = [];
  for (const [name, count] of [...surface.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const ceiling = ceilings[name];
    if (ceiling === undefined) {
      violations.push(
        `${name}: ${count} exported name(s) but no ceiling in export-ceiling.json — add one deliberately`,
      );
    } else if (count > ceiling) {
      violations.push(`${name}: ${count} exported name(s) exceeds its ceiling of ${ceiling}`);
    }
  }
  return violations;
}

/**
 * Packages exempt from the one-entry-per-name rule. Dated 2026-12-18 (surface S8):
 * `@openclinxr/xr-scene` belongs to the hair lane, which S8 must not touch; it measured
 * zero duplicate names when this exemption was added.
 */
export const DUPLICATE_NAME_EXEMPT_PACKAGES: ReadonlySet<string> = new Set(["@openclinxr/xr-scene"]);

export type DuplicateExportedName = {
  packageName: string;
  symbol: string;
  /** `exports` keys publishing the name, in declared order. */
  entries: string[];
};

/**
 * Names published from more than one entry of the same package, from checker export sets
 * keyed by entry. Pure, so the rule is fixture-testable without a TS program. Sorted by
 * package, then symbol.
 */
export function findDuplicateExportedNames(
  packages: readonly { name: string; entries: readonly { key: string; names: ReadonlySet<string> }[] }[],
  exempt: ReadonlySet<string> = DUPLICATE_NAME_EXEMPT_PACKAGES,
): DuplicateExportedName[] {
  const found: DuplicateExportedName[] = [];
  for (const p of packages) {
    if (exempt.has(p.name)) continue;
    const where = new Map<string, string[]>();
    for (const entry of p.entries) {
      for (const symbol of entry.names) {
        const keys = where.get(symbol) ?? [];
        keys.push(entry.key);
        where.set(symbol, keys);
      }
    }
    for (const [symbol, entries] of [...where.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (entries.length > 1) found.push({ packageName: p.name, symbol, entries });
    }
  }
  return found.sort((a, b) => a.packageName.localeCompare(b.packageName) || a.symbol.localeCompare(b.symbol));
}

/** One line per duplicate: `package: "symbol" is published by ".", "./subpath"`. */
export function formatDuplicateExportedNames(duplicates: readonly DuplicateExportedName[]): string[] {
  return duplicates.map(
    (d) => `${d.packageName}: ${JSON.stringify(d.symbol)} is published by ${d.entries.map((e) => JSON.stringify(e)).join(", ")}`,
  );
}

/** Every name a workspace package publishes from more than one entry, checker-measured. */
export function duplicateExportedNames(repoRoot: string = REPO_ROOT): DuplicateExportedName[] {
  const packages = workspacePackages(repoRoot);
  const uniqueFiles = [...new Set(packages.flatMap((p) => p.entryFiles))].sort((a, b) => Number(a > b) - Number(a < b));
  const sets = checkerExportSets(uniqueFiles, repoRoot);
  return findDuplicateExportedNames(
    packages.map((p) => ({
      name: p.name,
      entries: p.entries.map((e) => ({ key: e.key, names: sets.get(e.file) ?? new Set<string>() })),
    })),
  );
}
