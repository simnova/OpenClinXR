import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import ts from "typescript";
import { dependenciesClosure, packageForFile, REPO, type WorkspacePackage } from "./lib.js";

/** The packages a package's tsconfig.json tells `tsc --build` to compile first, as repo-relative folders. */
export function referencedFolders(dir: string, tsconfigText: string): string[] {
  const { config } = ts.parseConfigFileTextToJson("tsconfig.json", tsconfigText) as { config?: { references?: { path: string }[] } };
  return (config?.references ?? []).map(({ path }) => posix.normalize(posix.join(dir, path)));
}

/**
 * `tsc --build` compiles every referenced project itself. Turbo orders tasks by package.json only,
 * so a reference to a package that is not a dependency lets two compilers write one dist folder at
 * once, and Turbo can cache the half-written file. Each such reference is returned as one line.
 */
export function referencesOutsideDependencies(
  packages: readonly WorkspacePackage[],
  referencesOf: (dir: string) => readonly string[],
): string[] {
  const breaks: string[] = [];
  for (const pkg of packages) {
    const ordered = dependenciesClosure([pkg.name], packages);
    for (const folder of referencesOf(pkg.dir)) {
      const target = packageForFile(`${folder}/tsconfig.json`, packages);
      if (target !== undefined && target.name !== pkg.name && !ordered.has(target.name)) {
        breaks.push(`${pkg.dir}/tsconfig.json references ${target.name}, which ${pkg.name} does not depend on in package.json`);
      }
    }
  }
  return breaks;
}

export function tsconfigReferences(dir: string): string[] {
  const file = join(REPO, dir, "tsconfig.json");
  return existsSync(file) ? referencedFolders(dir, readFileSync(file, "utf8")) : [];
}
