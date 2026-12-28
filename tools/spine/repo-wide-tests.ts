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
 * 5. It walks a source tree: readdir plus an `endsWith(".ts")` filter (plain
 *    or `.test.ts`) plus a readFile call, or an `apps/`/`packages/` literal.
 *    The walked directory need not be named by literal: `import.meta` dirs
 *    and helper functions returning the file list are still source walks.
 * 6. It scans sources with the TypeScript checker (`ts.createProgram` /
 *    `createSourceFile`).
 * 7. One level of local helper indirection (review correction): a local
 *    function/arrow whose body reads a file through one of its parameters,
 *    called with a `.ts`/config/invariant path (directly, through a `const`
 *    or a `new URL(...)` const, or as a loop variable over such paths).
 *    E.g. `function read(file: URL) { return readFileSync(file, "utf8"); }`
 *    called as `read(RUNTIME_TYPES)`, or `expectSnippetInFile(label, file, s)`
 *    called with a `path.join(HERE, "measure.ts")` const.
 * 8. A readFile call over a loop variable bound to a const collection of
 *    `.ts` paths (`for (const f of SOURCES) readFileSync(f, ...)`).
 *
 * Tests that only read their own fixtures, temp dirs, generic JSON data or
 * binary assets (e.g. .glb rigs under a package's public dir) are not
 * selected: a change to a non-TS file under `packages/` or `apps/` already
 * forces a full run via untraceableAssetChanges, and code they exercise
 * arrives through imports. Borderline disk-reading source
 * tests are included — a false positive costs seconds, a miss costs a
 * merged violation.
 */

export const ARCHITECTURE_RULES_PREFIX = "packages/openclinxr-verification/architecture-rules/";

const INVARIANT_FILE = /(?:export-ceiling|public-api|consumes|thinning-policy|thinning)\.json/;
const CONFIG_FILE = /(?:package\.json|tsconfig[^"'`]*\.json|vitest\.config\.|vite\.config\.)/;
const SOURCE_EXT = /\.tsx?\b/;
const HAS_FS_CALL = /\b(?:readFileSync|readdirSync|existsSync|statSync|readFile|readdir|globSync)\s*\(/;
const FS_READ_CALL = /\b(?:readFileSync|readdirSync|existsSync|statSync|readFile|readdir|globSync|glob)\s*\(/g;
const TS_WALK_FILTER = /endsWith\(\s*["'`](?:\.test)?\.tsx?["'`]\s*\)/;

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

function identifiers(text: string): string[] {
  return text.match(/[A-Za-z_$][\w$]*/g) ?? [];
}

/** Index of the delimiter matching the one at `openIndex`, string/comment aware. */
function matchingDelimiter(source: string, openIndex: number, open: string, close: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIndex; i < source.length; i += 1) {
    const c = source[i] as string;
    const next = source[i + 1] ?? "";
    if (quote !== null) {
      if (c === "\\") i += 1;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end < 0) return -1;
      i = end + 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
    } else if (c === open) {
      depth += 1;
    } else if (c === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Split on commas that are not nested or inside a string/comment. */
function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i] as string;
    const next = text[i + 1] ?? "";
    if (quote !== null) {
      if (c === "\\") i += 1;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "/" && next === "/") {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl;
      continue;
    }
    if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(" || c === "[" || c === "{" || c === "<") depth += 1;
    else if (c === ")" || c === "]" || c === "}" || c === ">") depth = Math.max(0, depth - 1);
    else if (c === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/** Argument text of every filesystem-read call, paren-balanced and string-aware. */
function callArguments(source: string, calls: RegExp = FS_READ_CALL): string[] {
  const args: string[] = [];
  for (const match of source.matchAll(calls)) {
    const open = (match.index ?? 0) + match[0].length - 1;
    const close = matchingDelimiter(source, open, "(", ")");
    if (close >= 0) args.push(source.slice(open + 1, close));
  }
  FS_READ_CALL.lastIndex = 0;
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

function paramNames(paramsText: string): string[] {
  if (paramsText.trim() === "") return [];
  return splitTopLevel(paramsText).map((part) => {
    const trimmed = part.trim().replace(/^\.\.\./, "");
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) return "";
    return /^[A-Za-z_$][\w$]*/.exec(trimmed)?.[0] ?? "";
  });
}

interface LocalFunction {
  name: string;
  params: string[];
  body: string;
}

/** Body slice starting at the first `{` at/after `from` (or -1), or the expression to `;`. */
function functionBody(source: string, from: number, braceBody: boolean): string {
  let i = from;
  while (i < source.length && /\s/.test(source[i] as string)) i += 1;
  if (braceBody || source[i] === "{") {
    const open = source.indexOf("{", i);
    if (open < 0) return "";
    const close = matchingDelimiter(source, open, "{", "}");
    return close < 0 ? source.slice(open + 1) : source.slice(open + 1, close);
  }
  // Expression-bodied arrow: up to the first semicolon outside a string/comment.
  let quote: string | null = null;
  for (let j = i; j < source.length; j += 1) {
    const c = source[j] as string;
    if (quote !== null) {
      if (c === "\\") j += 1;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === ";") return source.slice(i, j);
  }
  return source.slice(i);
}

/** Local `function name(...) {...}` and `const name = (...) => ...` definitions. */
function localFunctions(source: string): LocalFunction[] {
  const out: LocalFunction[] = [];
  const seen = new Set<number>();
  const push = (name: string, paramsText: string, body: string, at: number) => {
    if (seen.has(at)) return;
    seen.add(at);
    out.push({ name, params: paramNames(paramsText), body });
  };
  for (const match of source.matchAll(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^<>]*>)?\s*\(/g)) {
    const open = (match.index ?? 0) + match[0].length - 1;
    const close = matchingDelimiter(source, open, "(", ")");
    if (close < 0) continue;
    push(match[1] as string, source.slice(open + 1, close), functionBody(source, close + 1, true), match.index ?? 0);
  }
  const arrowRe =
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?:<[^=;]*>)?\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\s*\*?\s*(?:[A-Za-z_$][\w$]*)?\s*)?\(/g;
  for (const match of source.matchAll(arrowRe)) {
    const open = (match.index ?? 0) + match[0].length - 1;
    const close = matchingDelimiter(source, open, "(", ")");
    if (close < 0) continue;
    const arrow = source.indexOf("=>", close + 1);
    const semi = source.indexOf(";", close + 1);
    if (arrow < 0 || (semi >= 0 && semi < arrow)) continue;
    push(match[1] as string, source.slice(open + 1, close), functionBody(source, arrow + 2, false), match.index ?? 0);
  }
  const singleRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*=>/g;
  for (const match of source.matchAll(singleRe)) {
    const arrowEnd = (match.index ?? 0) + match[0].length;
    push(match[1] as string, match[2] as string, functionBody(source, arrowEnd, false), match.index ?? 0);
  }
  return out;
}

/** Parameter indexes through which a local function's body reads a file from disk. */
function readerPathParams(fn: LocalFunction): number[] {
  const fsArgs = callArguments(fn.body, /\b(?:readFileSync|readdirSync|existsSync|statSync|readFile|readdir|globSync|glob)\s*\(/g);
  if (fsArgs.length === 0) return [];
  const assignments = new Map<string, Set<string>>();
  for (const match of fn.body.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=([^;]*);/g)) {
    assignments.set(match[1] as string, new Set(identifiers(match[2] ?? "")));
  }
  const needed = new Set<string>();
  for (const arg of fsArgs) {
    for (const id of identifiers(arg)) needed.add(id);
  }
  const pathParams = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const param of fn.params) {
      if (param !== "" && needed.has(param) && !pathParams.has(param)) {
        pathParams.add(param);
        changed = true;
      }
    }
    for (const [name, rhsIds] of assignments) {
      if (!needed.has(name)) continue;
      for (const id of rhsIds) {
        if (!needed.has(id)) {
          needed.add(id);
          changed = true;
        }
      }
    }
  }
  return fn.params.flatMap((param, i) => (param !== "" && pathParams.has(param) ? [i] : []));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Argument texts of every call to a local function (definition excluded). */
function callSiteArguments(source: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`\\b${escapeRegExp(name)}\\s*\\(`, "g");
  for (const match of source.matchAll(re)) {
    const at = match.index ?? 0;
    if (source[at - 1] === ".") continue;
    if (/function\s*\*?\s*$/.test(source.slice(Math.max(0, at - 16), at))) continue;
    const open = at + match[0].length - 1;
    const close = matchingDelimiter(source, open, "(", ")");
    if (close >= 0) out.push(source.slice(open + 1, close));
  }
  return out;
}

/** Variables bound by `for (const x of COLLECTION)` where COLLECTION holds `.ts` paths. */
function tsLoopVariables(source: string, defs: Map<string, string>): Set<string> {
  const vars = new Set<string>();
  const re = /\bfor\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s+of\s+([A-Za-z_$][\w$]*)/g;
  for (const match of source.matchAll(re)) {
    const def = defs.get(match[2] as string);
    if (def !== undefined && indirectTargetHit(def)) vars.add(match[1] as string);
  }
  return vars;
}

export function isRepoWideTest(file: string, source: string): boolean {
  if (file.startsWith(ARCHITECTURE_RULES_PREFIX)) return true;
  const defs = constDefinitions(source);
  const loopVars = tsLoopVariables(source, defs);
  for (const arg of callArguments(source)) {
    if (directTargetHit(arg)) return true;
    for (const id of identifiers(arg)) {
      if (loopVars.has(id)) return true;
      const def = defs.get(id);
      if (def !== undefined && indirectTargetHit(def)) return true;
    }
  }
  if (HAS_FS_CALL.test(source) && INVARIANT_FILE.test(source)) return true;
  if (
    /\b(?:readdirSync|readdir)\s*\(/.test(source) &&
    TS_WALK_FILTER.test(source) &&
    (/\b(?:readFileSync|readFile)\s*\(/.test(source) || /["'`](?:apps|packages)\//.test(source))
  ) {
    return true;
  }
  if (/\bts\.createProgram\s*\(|createSourceFile\s*\(/.test(source)) return true;
  // One level of helper indirection: local reader called with a source path.
  for (const fn of localFunctions(source)) {
    const pathParams = readerPathParams(fn);
    if (pathParams.length === 0) continue;
    for (const callArgs of callSiteArguments(source, fn.name)) {
      const parts = splitTopLevel(callArgs);
      for (const index of pathParams) {
        const arg = parts[index];
        if (arg === undefined) continue;
        if (directTargetHit(arg)) return true;
        for (const id of identifiers(arg)) {
          if (loopVars.has(id)) return true;
          const def = defs.get(id);
          if (def !== undefined && indirectTargetHit(def)) return true;
        }
      }
    }
  }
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
