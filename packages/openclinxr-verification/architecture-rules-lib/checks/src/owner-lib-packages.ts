import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * A `<owner>-lib` folder beside a package holds the parts that belong to that package alone:
 *
 *   packages/openclinxr/room-building/                   @openclinxr/room-building
 *   packages/openclinxr/room-building-lib/stage-cache/   @room-building-lib/stage-cache
 *
 * A part is a full package with its own public interface and tests, but only its owner and the
 * other parts of the same owner may use it. When a second package needs it, move it up beside
 * the owner and give it an `@openclinxr/` name.
 *
 * Turborepo's boundary tags cannot express this: `dependents.allow` also applies to indirect
 * dependents, so every app that uses the owner would be refused (measured on turbo 2.11.17).
 */
export const LIB_SUFFIX = "-lib";

type Manifest = {
  name?: string;
  private?: boolean;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

/** The given package roots plus every `<owner>-lib` folder directly inside one of them. */
export function withLibRoots(repoRoot: string, roots: readonly string[]): string[] {
  return roots.flatMap((root) => {
    const abs = join(repoRoot, root);
    if (!existsSync(abs)) return [root];
    const libs = readdirSync(abs, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.endsWith(LIB_SUFFIX))
      .map((entry) => `${root}/${entry.name}`);
    return [root, ...libs.sort()];
  });
}

export type LibPart = { name: string; dir: string; owner: string; scope: string };

const readManifest = (repoRoot: string, dir: string): Manifest =>
  JSON.parse(readFileSync(join(repoRoot, dir, "package.json"), "utf8")) as Manifest;

/** Every package that breaks the layout or uses a part it does not own; empty when all is well. */
export function ownerLibViolations(repoRoot: string, files: readonly string[] = trackedFiles(repoRoot)): string[] {
  const violations: string[] = [];
  const parts: LibPart[] = [];
  const packageDirs = files.filter((file) => basename(file) === "package.json").map((file) => dirname(file));
  for (const dir of packageDirs) {
    if (dir.endsWith(LIB_SUFFIX) && packageDirs.some((other) => dirname(other) === dir)) {
      violations.push(`${dir}: a -lib folder only groups parts and must not be a package itself`);
    }
    const folder = dirname(dir);
    if (!folder.startsWith("packages/") || !folder.endsWith(LIB_SUFFIX)) continue;
    const manifest = readManifest(repoRoot, dir);
    const name = manifest.name ?? "(no name)";
    const ownerDir = folder.slice(0, -LIB_SUFFIX.length);
    if (!packageDirs.includes(ownerDir)) {
      violations.push(`${name}: no owner package at ${ownerDir}`);
      continue;
    }
    const owner = readManifest(repoRoot, ownerDir).name ?? "(no name)";
    const scope = `@${owner.split("/").at(-1)}${LIB_SUFFIX}`;
    const expected = `${scope}/${basename(dir)}`;
    if (name !== expected) violations.push(`${dir}: named ${name}, expected ${expected}`);
    if (manifest.private !== true) violations.push(`${name}: must be private`);
    parts.push({ name, dir, owner, scope });
  }
  if (parts.length === 0) return violations;

  const dirsByLength = packageDirs.filter((dir) => dir !== ".").sort((a, b) => b.length - a.length);
  const nameByDir = new Map(dirsByLength.map((dir) => [dir, readManifest(repoRoot, dir).name ?? dir]));
  const userOf = (file: string): string => {
    const dir = dirsByLength.find((candidate) => file.startsWith(`${candidate}/`));
    return dir === undefined ? file : (nameByDir.get(dir) ?? dir);
  };
  const byName = new Map(parts.map((part) => [part.name, part]));
  const mayUse = (user: string, part: LibPart): boolean => user === part.owner || user.startsWith(`${part.scope}/`);
  const specifier = new RegExp(`["'\`](${[...new Set(parts.map((part) => part.scope))].join("|")})/([\\w.-]+)`, "gu");

  for (const file of files) {
    const isManifest = basename(file) === "package.json";
    if (!isManifest && !/\.(?:[cm]?[jt]s|[jt]sx)$/u.test(file)) continue;
    const abs = join(repoRoot, file);
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, "utf8");
    const used = new Set<string>();
    if (isManifest) {
      const m = JSON.parse(text) as Manifest;
      for (const table of [m.dependencies, m.devDependencies, m.peerDependencies, m.optionalDependencies]) {
        for (const dependency of Object.keys(table ?? {})) used.add(dependency);
      }
    } else {
      for (const line of text.split("\n")) {
        if (!/\b(?:from|import|require|export|mock|resolve)\b/u.test(line)) continue;
        for (const match of line.matchAll(specifier)) used.add(`${match[1]}/${match[2]}`);
      }
    }
    for (const name of used) {
      const part = byName.get(name);
      if (part !== undefined && !mayUse(userOf(file), part)) {
        violations.push(`${file}: uses ${name}, which belongs to ${part.owner}`);
      }
    }
  }
  return violations.sort((a, b) => Number(a > b) - Number(a < b));
}

function trackedFiles(repoRoot: string): string[] {
  return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: repoRoot, encoding: "utf8", maxBuffer: 1 << 28 })
    .split("\n")
    .filter((file) => file !== "" && existsSync(join(repoRoot, file)));
}
