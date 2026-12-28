import { readFileSync } from "node:fs";

/**
 * Derivation of the repository-wide ("always-run") test set for affected-mode
 * unit runs. `vitest --changed` selects tests through the import graph, so a
 * test that reads a source/config file from disk instead of importing it is
 * invisible to selection (IS-86: PR #813). These tests must run on every
 * affected-mode invocation, whatever changed; everything else keeps
 * `--changed` selection.
 *
 * A test is repository-wide when any of these holds:
 * 1. It lives in the architecture-rules package, whose whole purpose is
 *    repo-wide invariants (archunit-tests plus checks/).
 * 2. A filesystem-read call reads a TypeScript source file as text, or a
 *    repo-wide config/invariant file (export-ceiling.json, public-api.json,
 *    consumes.json, thinning-*.json, package.json, tsconfig*.json,
 *    vitest/vite config, a `budget`-named file, or the `apps`/`packages`
 *    root directories), directly in the call argument.
 * 3. The same, through one `const` indirection (e.g. `readFileSync(GENERATE_TS)`
 *    where GENERATE_TS is defined in the same file with a `.ts` path).
 * 4. It reads a filesystem path and mentions an invariant file name anywhere
 *    (covers indirection through helpers/parameters).
 * 5. It walks a source tree: readdir plus an `endsWith(".ts")` filter plus an
 *    `apps/` or `packages/` literal.
 * 6. It scans sources with the TypeScript checker (`ts.createProgram` /
 *    `createSourceFile`).
 *
 * Tests that only read their own fixtures, temp dirs or binary assets
 * (e.g. .glb rigs under a package's public dir) are not selected: asset
 * changes already force a full run via untraceableAssetChanges, and code
 * they exercise arrives through imports. Borderline disk-reading source
 * tests are included — a false positive costs seconds, a miss costs a
 * merged violation.
 */

export const ARCHITECTURE_RULES_PREFIX = "packages/openclinxr-verification/architecture-rules/";

const INVARIANT_FILE = /(?:export-ceiling|public-api|consumes|thinning-policy|thinning)\.json/;
const CONFIG_FILE = /(?:package\.json|tsconfig[^"'`]*\.json|vitest\.config\.|vite\.config\.)/;
const SOURCE_EXT = /\.tsx?\b/;
const HAS_FS_CALL = /\b(?:readFileSync|readdirSync|existsSync|statSync|readFile|readdir|globSync)\s*\(/;

/** Repo-wide target appearing directly in a filesystem call argument. */
function directTargetHit(arg: string): boolean {
  return (
    SOURCE_EXT.test(arg) ||
    INVARIANT_FILE.test(arg) ||
    CONFIG_FILE.test(arg) ||
    /["'`](?:apps|packages)["'`]/.test(arg) ||
    /["'`][^"'`\n]*budget[^"'`\n]*["'`]/.test(arg)
  );
}

/** Repo-wide target appearing in a const definition the call argument uses. */
function indirectTargetHit(definition: string): boolean {
  return SOURCE_EXT.test(definition) || INVARIANT_FILE.test(definition) || CONFIG_FILE.test(definition);
}

/** Argument text of every filesystem-read call, paren-balanced and string-aware. */
function callArguments(source: string): string[] {
  const args: string[] = [];
  const fsCall = /\b(?:readFileSync|readdirSync|existsSync|statSync|readFile|readdir|globSync|glob)\s*\(/g;
  for (const match of source.matchAll(fsCall)) {
    let i = (match.index ?? 0) + match[0].length;
    const start = i;
    let depth = 1;
    let quote: string | null = null;
    while (i < source.length && depth > 0) {
      const c = source[i] as string;
      if (quote !== null) {
        if (c === "\\") i += 1;
        else if (c === quote) quote = null;
      } else if (c === '"' || c === "'" || c === "`") {
        quote = c;
      } else if (c === "(") {
        depth += 1;
      } else if (c === ")") {
        depth -= 1;
      }
      i += 1;
    }
    args.push(source.slice(start, i - 1));
  }
  return args;
}

/** In-file `const NAME = ...;` definitions (first statement only), by name. */
function constDefinitions(source: string): Map<string, string> {
  const defs = new Map<string, string>();
  const re = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)[^;=]*=(?!=)([^;]*);/g;
  for (const match of source.matchAll(re)) {
    const name = match[1] as string;
    if (!defs.has(name)) defs.set(name, match[2] ?? "");
  }
  return defs;
}

export function isRepoWideTest(file: string, source: string): boolean {
  if (file.startsWith(ARCHITECTURE_RULES_PREFIX)) return true;
  const defs = constDefinitions(source);
  for (const arg of callArguments(source)) {
    if (directTargetHit(arg)) return true;
    for (const id of arg.match(/[A-Za-z_$][\w$]*/g) ?? []) {
      const def = defs.get(id);
      if (def !== undefined && indirectTargetHit(def)) return true;
    }
  }
  if (HAS_FS_CALL.test(source) && INVARIANT_FILE.test(source)) return true;
  if (
    /\b(?:readdirSync|readdir)\s*\(/.test(source) &&
    /endsWith\(["']\.tsx?["']\)/.test(source) &&
    /["'`](?:apps|packages)\//.test(source)
  ) {
    return true;
  }
  if (/\bts\.createProgram\s*\(|createSourceFile\s*\(/.test(source)) return true;
  return false;
}

/**
 * The always-run subset of `included` (already excludes-filtered), in input
 * order. `readSource` is injectable for tests; unreadable files are skipped
 * (they cannot be run either, and includedTestFiles listed only tracked files).
 */
export function repoWideTestFiles(
  included: readonly string[],
  readSource: (file: string) => string = (file) => readFileSync(file, "utf8"),
): string[] {
  const out: string[] = [];
  for (const file of included) {
    if (file.startsWith(ARCHITECTURE_RULES_PREFIX)) {
      out.push(file);
      continue;
    }
    let source: string;
    try {
      source = readSource(file);
    } catch {
      continue;
    }
    if (isRepoWideTest(file, source)) out.push(file);
  }
  return out;
}
