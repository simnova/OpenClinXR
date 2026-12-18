import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { REPO_ROOT } from "./entrypoint-imports-resolve.js";

/**
 * Imports that reach into ANOTHER workspace package's files by relative path, past its
 * `package.json` `exports` map.
 *
 * WHY. A package's exports map is its public surface: what it names there is the contract, the
 * rest is free to move. A relative import such as
 * `../../../packages/openclinxr/xr-dialogue/src/actor-audio-playback-clock.js` binds the importer
 * to a private file, so renaming, splitting or deleting that file breaks a consumer the package
 * cannot see. It also widens what an agent must read to change one package safely: the package
 * plus every deep importer anywhere in the repo.
 *
 * MEASURED 2026-12-17 on main da6ec9412. Relative imports into another package's `src/`: 192 in
 * `tools/` (104 more `tools/` imports go through a package name) and 16 in `apps/` and
 * `packages/`. This check counts every such import site, not only `src/`.
 *
 * WHAT IS COUNTED, PRECISELY. In every .ts/.tsx/.mts/.cts/.mjs file under `apps/`, `packages/`
 * and `tools/`: each line-leading `import ... from "<rel>"`, `export ... from "<rel>"`, side-effect
 * `import "<rel>"`, and each `import("<rel>")` with a literal specifier, where `<rel>` starts with
 * `.`. The specifier is resolved against the importing file's directory; the owner of a path is
 * the deepest directory above it holding a `package.json`. A site counts when the target has an
 * owner and the importer's owner differs (an importer in `tools/` has none, so any package-owned
 * target counts). Bare specifiers (`@openclinxr/x/sub`) are not counted: Node and TypeScript both
 * enforce the exports map for them.
 */

const SCAN_ROOTS = ["apps", "packages", "tools"];
const SKIP_DIRS = new Set(["node_modules", "dist", ".git", ".turbo", "coverage", "build", ".vite"]);
const SOURCE_FILE = /\.(?:ts|tsx|mts|cts|mjs)$/u;
const STATIC_SPECIFIER = /^\s*(?:import|export)\b[^"'`]*?(?:\bfrom\s+|\bimport\s+)["'](\.[^"']*)["']/gmu;
const DYNAMIC_SPECIFIER = /\bimport\(\s*["'](\.[^"']*)["']\s*\)/gu;

export type PackageInternalsImport = {
  /** The importing file, repo-relative. */
  file: string;
  /** The specifier as written. */
  specifier: string;
  /** The package directory the specifier lands in, repo-relative. */
  targetPackage: string;
};

function walk(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (SOURCE_FILE.test(entry.name) && !entry.name.endsWith(".d.ts")) out.push(full);
  }
}

/** The deepest directory at or above `path` (and below the repo root) that holds a package.json. */
function ownerPackage(path: string, repoRoot: string, cache: Map<string, string | null>): string | null {
  let dir = path;
  const visited: string[] = [];
  while (dir.startsWith(repoRoot + sep)) {
    const cached = cache.get(dir);
    if (cached !== undefined) {
      for (const v of visited) cache.set(v, cached);
      return cached;
    }
    visited.push(dir);
    if (existsSync(join(dir, "package.json"))) {
      for (const v of visited) cache.set(v, dir);
      return dir;
    }
    dir = dirname(dir);
  }
  for (const v of visited) cache.set(v, null);
  return null;
}

export function packageInternalsImports(repoRoot: string = REPO_ROOT): PackageInternalsImport[] {
  const files: string[] = [];
  for (const root of SCAN_ROOTS) walk(join(repoRoot, root), files);
  const cache = new Map<string, string | null>();
  const found: PackageInternalsImport[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const specifiers = [
      ...[...text.matchAll(STATIC_SPECIFIER)].map((m) => m[1] ?? ""),
      ...[...text.matchAll(DYNAMIC_SPECIFIER)].map((m) => m[1] ?? ""),
    ];
    if (specifiers.length === 0) continue;
    const importer = ownerPackage(dirname(file), repoRoot, cache);
    for (const specifier of specifiers) {
      const target = ownerPackage(dirname(resolve(dirname(file), specifier)), repoRoot, cache);
      if (target === null || target === importer) continue;
      found.push({ file: relative(repoRoot, file), specifier, targetPackage: relative(repoRoot, target) });
    }
  }
  return found.sort((a, b) => a.file.localeCompare(b.file) || a.specifier.localeCompare(b.specifier));
}
