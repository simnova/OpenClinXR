import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { checkerExportSets, REPO_ROOT } from "./entrypoint-imports-resolve.js";
import { workspacePackages } from "./package-export-surface.js";

export { packageInternalsImports } from "./package-internals-imports.js";

/**
 * Public-interface boundaries (IntentMeans clauses A, B-bare and C2), measured over the
 * whole workspace in one scan.
 *
 * WHY. A published symbol that only tests import is not a public interface, it is test
 * scaffolding wearing a public name: parallel agents cannot tell whether it is contract
 * or crystal, so nobody dares move the internals behind it. The same goes for a bare
 * specifier that names another package's `src/` tree or a subpath its `exports` map never
 * published, and for import cycles, which weld two packages (or files) into one change
 * unit. Measured 2026-12-28 (logs-is85 analysis, regex scanner): clause A test-only 139
 * of 1,701 published symbols, plus 10 unused; clause B bare deep/unpublished 0 real;
 * clause C2 package-level cycles 0, file-level 31 SCCs / 139 files. This checker is the
 * AST/checker version of that measurement; its own counts land in the baseline files the
 * archunit test diffs against, and the test header records the delta.
 *
 * CLAUSE A (test-only / unused published symbols). A published symbol is every name the
 * TypeScript checker reports for an `exports`-map entry file (`checkerExportSets`, the
 * same instrument as the export-ceiling test), followed through re-exports to its origin
 * module. Its consumers are every named / default / namespace / side-effect / dynamic
 * import of that origin anywhere under `apps/`, `packages/` and `tools/`, parsed from
 * the AST (so a specifier inside a comment or a template literal is not a consumer).
 * `import type` counts (conservative). Re-export statements in an entry file of the
 * origin's own package are publishing, not consumption, and are excluded; an entry file
 * that imports a name only to re-export it locally gets the same exclusion. A symbol
 * with a test consumer and no non-test consumer (production under `apps/`/`packages/`,
 * or any non-test file under `tools/`) is test-only; a symbol with no consumer at all is
 * unused. The two classes have separate shrink-only baselines (see the archunit test):
 * a row not in its baseline fails, and a baseline row that no longer violates fails as
 * stale, so each baseline can only shrink. Rows are keyed by package + symbol, never by
 * subpath, so re-publishing an already-baselined symbol under a new subpath creates no
 * loophole, while a genuinely new symbol always fails. The per-package export ceiling
 * (shrink-only `export-ceiling.json`) is the second loophole guard: a new subpath
 * publishing internals raises that package's checker count and needs a deliberate
 * ceiling edit, and the symbols it publishes then face this clause on their own merits.
 *
 * CLAUSE B-BARE (no deep or unpublished bare specifiers). A bare specifier (not starting
 * with `.`) that names a workspace package from a different workspace package, an app
 * package, or `tools/` must name a published `exports` subpath; a subpath under `/src/`
 * or `/dist/`, or one the target's `exports` map does not publish, is a violation and
 * the count must be zero (there is no baseline). Specifiers are read from the AST, never
 * regexed, so fixture strings inside template literals or comments — the two false
 * positives the regex scanner found in `actor-audio-app-owned-integration` — do not
 * count. The relative half of clause B is deliberately NOT re-implemented here: it stays
 * in `package-internals-imports.ts` (`packageInternalsImports`, re-exported above) and
 * its existing archunit test, which already enforces production = 0 and a shrink-only
 * total ceiling.
 *
 * CLAUSE C1 (tests reaching inside their own package). A test file of any package
 * under `packages/` may import that package's non-test source files by relative path
 * only if the test file is listed in the shrink-only baseline
 * `public-interface-tests-reaching-inside.baseline.txt` (one repo-relative path per
 * line, sorted, compared with `parseBaselineRows` / `baselineDrift` in the archunit
 * test). Importing another test file, a `*.test-support.ts` file or a fixture
 * (`fixture` in the target path) by relative path is not a violation: those are test
 * infrastructure, not the package's public surface. A test file not in the baseline
 * that reaches inside fails with the remedy (import by package name or a published
 * subpath, or move the logic into a smaller package); a baseline row whose file no
 * longer reaches inside, or no longer exists, fails as stale, so the baseline only
 * shrinks. TI1 (2026-12-28) converted every test whose every own-package import
 * names only published symbols to the package name / a published subpath, so tests
 * read the built package (turbo builds a package before its `test:unit`); what
 * remains baselined is measured in the archunit test header. Strict (new/declared)
 * packages get no baseline room: clause E(a) below already fails their internal
 * test imports with zero tolerance, baseline or not.
 *
 * CLAUSE D (cross-package filesystem source reads in tests, IS-91). A test file under
 * `packages/` or `apps/` (this archunit package excluded — repo-wide scans are its job)
 * must not read another workspace package's or app's source/manifest files by filesystem
 * path: `readFileSync`/`readFile`/`existsSync`/`readdirSync`/`statSync` (and kin) whose
 * path argument resolves — through literals, `join`/`resolve`/`new URL` composition,
 * const assignments, helper-function parameters at their call sites, array/map/loop
 * variables, or a walked directory — to a repo-relative `packages/...` or `apps/...`
 * path outside the test file's own package directory. Such a read bypasses the public
 * interface exactly as a deep import does, and it silently invalidates Turbo's
 * per-package cache: the owning package can change without the reading package's
 * declared inputs changing. Reads of `apps/ui-xr/public/**` runtime assets are exempt
 * (PR 2 gives them a declared-input mechanism), as are own-package reads, temp-fixture
 * reads, and path-shaped strings that never reach a filesystem read (fixture data for a
 * pure policy function is not a read). Fix by asserting through the dependency's public
 * interface, moving the source-text check into the package that owns the source, or —
 * for a genuinely repo-wide invariant — moving it into this archunit package.
 *
 * CLAUSE C2 (cycles). Package-level cycles must be zero in both the workspace import
 * graph (derived from the production file graph) and the `package.json` dependency
 * graph. File-level cycles in the production file graph (non-test importers only,
 * `tools/` non-test files included, edges from every import/export/dynamic/side-effect
 * statement that resolves to a scanned file) are a shrink-only exact baseline of SCCs,
 * each identified by its sorted set of repo-relative files: a new SCC, or one that
 * grows, fails as unbaselined; one that disappears or shrinks fails as stale.
 *
 * STRICT PACKAGES — AUTOMATIC FOR NEW PACKAGES, PLUS DECLARED EXTRACTED (Patrick
 * 2026-12-27 functional decomposition; automatic rule 2026-12-27 correction). The
 * preferred remediation for a functional test-only export is to extract the
 * functionality into a separate package with its own public interface, consumed in
 * production by the original package — not to add a secondary subpath entry point to
 * the existing package (which exempts nothing), and not to point tests at internal
 * files. Every NEW package is held to the strict recursive rules with NO exception
 * and NO baseline, automatically, with no declaration needed: "new" means a workspace
 * package under `packages/` whose name is absent from
 * `public-interface-existing-packages.json` (the shrink-only manifest of workspace
 * packages generated from 4ea1071b5, origin/main before PR #815). Apps (`apps/`,
 * `apps/arena/`) are listed in that manifest for completeness but are composition
 * roots, not auto-strict library packages. Packages listed in
 * `public-interface-extracted-packages.json` are strict too (the manual declaration
 * is kept, but it is no longer required — e.g. `@xr-humanoid-animation-lib/eye-schedule`
 * is strict both ways). Strict means: (a) its own tests and every other package's
 * tests may import it only through its public interface (package name or a published
 * `exports` subpath), never its internal files by relative path and never through a
 * deep/unpublished bare specifier — the clause-C1 baseline above does not apply to
 * strict packages, so relative-path test imports cannot dodge the rule; (b) every
 * symbol it publishes must be consumed by non-test code of another package, app or
 * `tools/` file — a symbol consumed only by tests, only inside the package itself,
 * or not at all fails, and it cannot be grandfathered into the clause-A shrink-only
 * baselines (the archunit test also asserts no baseline row names a strict package);
 * (c) honesty: a declared package must exist, and every strict package must be
 * imported by non-test code of at least one other workspace package or app,
 * otherwise it is a decomposition (or a new package) nobody consumes in production.
 * Splitting must not become a way to expose test-only internals under a new name.
 *
 * The existing-packages manifest is SHRINK-ONLY: it carries `packageCountCeiling`
 * pinned to the baseline count (78 at 4ea1071b5; the archunit test also pins that
 * ceiling value), so a list longer than the ceiling fails
 * (`existing-packages-manifest-grew`) — adding a name to grandfather a new package
 * is exactly that failure. Removing a name is allowed only when its package is
 * deleted; removing a still-existing package's name makes that package new/strict
 * and it will fail (a)/(b)/(c) unless it genuinely complies. An absent manifest
 * makes only declared packages strict (temp fixtures), and the archunit test asserts
 * the manifest exists and matches this scan, so deleting it cannot silently disable
 * the rule in the real tree.
 *
 * NOT TESTED: symbols reached only through inference (a consumer of an exported function
 * whose return type is an exported type — un-exporting that type does not break
 * inference, and the package typecheck gates prove it); runtime string references to
 * export names or specifiers built at runtime; `require()` calls; import-type queries
 * (`import("...").T`); files outside `apps/`, `packages/` and `tools/`; and packages
 * with no `exports` map, which publish nothing this check can see (the export-ceiling
 * check counts them the same way). Wildcard `exports` entries are resolved for clause
 * B-bare published-ness but contribute no entry files to clause A, exactly as in the
 * ceiling check (the tree has none today).
 */

const SCAN_ROOTS = ["apps", "packages", "tools"] as const;
const SKIP_DIRS = new Set(["node_modules", "dist", ".git", ".turbo", "coverage", "build", ".vite", ".next"]);
const SOURCE_FILE = /\.(?:ts|tsx|mts|cts|mjs|js|jsx|cjs)$/u;
const PROBE_EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"] as const;
const DEEP_SUBPATH = /^\/(?:src|dist)(?:\/|$)/u;
const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

export function isTestFilePath(repoRelativePath: string): boolean {
  const path = repoRelativePath.split(sep).join("/");
  return (
    /\.(?:test|spec)\.[cm]?tsx?$/u.test(path) ||
    /\.(?:test|spec)\.[cm]?jsx?$/u.test(path) ||
    /(?:^|\/)tests?\//u.test(path) ||
    /(?:^|\/)__tests__\//u.test(path)
  );
}

function toPosix(repoRoot: string, absPath: string): string {
  return relative(repoRoot, absPath).split(sep).join("/");
}

function walk(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (SOURCE_FILE.test(entry.name) && !entry.name.endsWith(".d.ts")) out.push(full);
  }
}

// ---------------------------------------------------------------------------
// AST statement parsing
// ---------------------------------------------------------------------------

export type NamedBinding = {
  /** Name as exported by the target module (the left side of `as`). */
  imported: string;
  /** Local binding name (`import`) or exported name (`export ... from` / local export). */
  localOrExported: string;
};

export type ModuleStatement = {
  kind: "import" | "export" | "side-effect" | "dynamic";
  specifier: string;
  named: NamedBinding[];
  /** `import def from ...` (with `defaultLocal` set). */
  defaultImport: boolean;
  defaultLocal: string | null;
  /** `import * as ns from ...` or `export * as ns from ...`. */
  namespace: boolean;
  namespaceLocal: string | null;
  /** `export * from ...` (no clause). */
  star: boolean;
};

type ModuleRecord = {
  statements: ModuleStatement[];
  /** Names declared and exported by this file itself (`export function foo`, ...). */
  declaredExports: string[];
  /** Local export blocks: `export { local as exported }` with no module specifier. */
  localExports: NamedBinding[];
  hasDefaultExport: boolean;
};

function scriptKindFor(fileName: string): ts.ScriptKind {
  if (fileName.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (fileName.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/u.test(fileName)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function stringLiteralText(node: ts.Node | undefined): string | null {
  return node !== undefined && ts.isStringLiteralLike(node) ? node.text : null;
}

function collectBindingNames(name: ts.BindingName, out: string[]): void {
  if (ts.isIdentifier(name)) {
    out.push(name.text);
    return;
  }
  for (const element of name.elements) {
    if (!ts.isOmittedExpression(element)) collectBindingNames(element.name, out);
  }
}

function parseModuleRecord(text: string, fileName: string): ModuleRecord {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false, scriptKindFor(fileName));
  const statements: ModuleStatement[] = [];
  const declaredExports: string[] = [];
  const localExports: NamedBinding[] = [];
  let hasDefaultExport = false;

  const visitDynamic = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1
    ) {
      const specifier = stringLiteralText(node.arguments[0]);
      if (specifier !== null) {
        statements.push({
          kind: "dynamic",
          specifier,
          named: [],
          defaultImport: false,
          defaultLocal: null,
          namespace: false,
          namespaceLocal: null,
          star: false,
        });
      }
    }
    ts.forEachChild(node, visitDynamic);
  };

  // Most files contain no dynamic import; only walk their ASTs when the text says
  // one might be present (a comment/string hit just costs a walk, never a finding).
  const mayHaveDynamicImport = text.includes("import(") || text.includes("import (");
  for (const statement of source.statements) {
    if (mayHaveDynamicImport) visitDynamic(statement);
    if (ts.isImportDeclaration(statement)) {
      const specifier = stringLiteralText(statement.moduleSpecifier);
      if (specifier === null) continue;
      const clause = statement.importClause;
      if (clause === undefined) {
        statements.push({
          kind: "side-effect",
          specifier,
          named: [],
          defaultImport: false,
          defaultLocal: null,
          namespace: false,
          namespaceLocal: null,
          star: false,
        });
        continue;
      }
      const named: NamedBinding[] = [];
      let namespace = false;
      let namespaceLocal: string | null = null;
      const bindings = clause.namedBindings;
      if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
        namespace = true;
        namespaceLocal = bindings.name.text;
      } else if (bindings !== undefined && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          named.push({ imported: (element.propertyName ?? element.name).text, localOrExported: element.name.text });
        }
      }
      statements.push({
        kind: "import",
        specifier,
        named,
        defaultImport: clause.name !== undefined,
        defaultLocal: clause.name?.text ?? null,
        namespace,
        namespaceLocal,
        star: false,
      });
      continue;
    }

    if (ts.isExportDeclaration(statement)) {
      const specifier = statement.moduleSpecifier === undefined ? null : stringLiteralText(statement.moduleSpecifier);
      const clause = statement.exportClause;
      const named: NamedBinding[] = [];
      let namespace = false;
      let namespaceLocal: string | null = null;
      let star = false;
      if (clause !== undefined && ts.isNamespaceExport(clause)) {
        namespace = true;
        namespaceLocal = clause.name.text;
      } else if (clause !== undefined && ts.isNamedExports(clause)) {
        for (const element of clause.elements) {
          named.push({ imported: (element.propertyName ?? element.name).text, localOrExported: element.name.text });
        }
      }
      if (specifier === null) {
        // Local export block: `export { local as exported };`
        localExports.push(...named);
        continue;
      }
      if (clause === undefined) star = true;
      statements.push({
        kind: "export",
        specifier,
        named,
        defaultImport: false,
        defaultLocal: null,
        namespace,
        namespaceLocal,
        star,
      });
      continue;
    }

    const modifiers = ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : [];
    const isExported = modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (isExported) {
      if (modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) {
        hasDefaultExport = true;
        continue;
      }
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) collectBindingNames(declaration.name, declaredExports);
      } else if (
        ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isEnumDeclaration(statement)
      ) {
        if (statement.name !== undefined) declaredExports.push(statement.name.text);
      }
    }
  }

  return { statements, declaredExports, localExports, hasDefaultExport };
}

/** Every import/export/dynamic statement in one source text, from the AST. */
export function parseModuleStatements(text: string, fileName: string): ModuleStatement[] {
  return parseModuleRecord(text, fileName).statements;
}

// ---------------------------------------------------------------------------
// Clause D: cross-package filesystem source reads in tests (IS-91)
// ---------------------------------------------------------------------------

export type CrossPackageFsReadViolation = {
  file: string;
  /** Repo-relative path the read resolves to (may be a directory prefix). */
  targetPath: string;
  targetPackage: string | null;
  fsFunction: string;
  detail: string;
};

const FS_READ_FUNCTIONS = new Set([
  "readFileSync",
  "readFile",
  "existsSync",
  "readdirSync",
  "readdir",
  "statSync",
  "stat",
  "lstatSync",
  "lstat",
  "accessSync",
  "access",
  "openSync",
  "open",
  "createReadStream",
  "realpathSync",
  "realpath",
  "globSync",
  "glob",
]);
const FS_MODULES = new Set(["node:fs", "fs", "node:fs/promises", "fs/promises"]);
const CLAUSE_D_EXCLUDED_PREFIX = "packages/openclinxr-verification/architecture-rules/";

function normalizeRelPath(path: string): string {
  const stack: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

function appendPathSegments(base: string, segment: string): string {
  return normalizeRelPath(base === "" ? segment : `${base}/${segment}`);
}

function dirnameRel(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx < 0 ? "" : path.slice(0, idx);
}

/**
 * Find cross-package filesystem reads in one test source text. `fileRel` is the
 * repo-relative path of the test file and `ownerDirRel` the repo-relative directory
 * of the workspace package that owns it (`null` when unknown). Path arguments are
 * evaluated symbolically (see the clause D header); unresolved/temp paths yield no
 * candidates and never flag.
 */
export function findCrossPackageFsReadsInSource(
  fileRel: string,
  text: string,
  ownerDirRel: string | null,
  packageDirsRel: readonly { dirRel: string; name: string }[] = [],
): CrossPackageFsReadViolation[] {
  const filePosix = fileRel.split(sep).join("/");
  if (filePosix.startsWith(CLAUSE_D_EXCLUDED_PREFIX)) return [];
  const testDir = dirnameRel(filePosix);
  const source = ts.createSourceFile(filePosix, text, ts.ScriptTarget.Latest, false, scriptKindFor(filePosix));

  const assignments = new Map<string, ts.Expression[]>();
  const arrayLiteralNames = new Set<string>();
  const identValues = new Map<string, Set<string>>();
  const arrayElements = new Map<string, Set<string>>();
  const paramValues = new Map<string, Set<string>>();
  const functionReturns = new Map<string, Set<string>>();
  const functionsByName = new Map<string, { params: string[]; returnExprs: ts.Expression[] }>();
  const fsLocalNames = new Set<string>();

  const addValues = (map: Map<string, Set<string>>, key: string, values: Iterable<string>): void => {
    const set = map.get(key) ?? new Set<string>();
    for (const value of values) set.add(value);
    map.set(key, set);
  };
  const addAssignment = (name: string, init: ts.Expression): void => {
    const list = assignments.get(name) ?? [];
    list.push(init);
    assignments.set(name, list);
    if (ts.isArrayLiteralExpression(init)) arrayLiteralNames.add(name);
  };
  const paramNamesOf = (node: ts.FunctionLikeDeclaration): string[] =>
    node.parameters.flatMap((p) => (ts.isIdentifier(p.name) ? [p.name.text] : []));
  const collectReturns = (node: ts.Node, out: ts.Expression[]): void => {
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) return;
    if (ts.isReturnStatement(node) && node.expression !== undefined) out.push(node.expression);
    ts.forEachChild(node, (child) => collectReturns(child, out));
  };

  const visitCollect = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const spec = stringLiteralText(node.moduleSpecifier);
      if (spec !== null && FS_MODULES.has(spec) && node.importClause !== undefined) {
        const bindings = node.importClause.namedBindings;
        if (bindings !== undefined && ts.isNamedImports(bindings)) {
          for (const el of bindings.elements) {
            const imported = (el.propertyName ?? el.name).text;
            if (FS_READ_FUNCTIONS.has(imported)) fsLocalNames.add(el.name.text);
          }
        } else if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
          // Member calls (`fs.readFileSync`) are recognised by property name below.
        }
      }
    }
    if (ts.isFunctionDeclaration(node) && node.name !== undefined && node.body !== undefined) {
      const returnExprs: ts.Expression[] = [];
      collectReturns(node.body, returnExprs);
      functionsByName.set(node.name.text, { params: paramNamesOf(node), returnExprs });
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) {
      addAssignment(node.name.text, node.initializer);
      const init = node.initializer;
      if (
        (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) &&
        !(ts.isArrowFunction(init) && !ts.isBlock(init.body))
      ) {
        const returnExprs: ts.Expression[] = [];
        if (ts.isBlock(init.body)) collectReturns(init.body, returnExprs);
        functionsByName.set(node.name.text, { params: paramNamesOf(init), returnExprs });
      } else if (ts.isArrowFunction(init) && !ts.isBlock(init.body)) {
        functionsByName.set(node.name.text, { params: paramNamesOf(init), returnExprs: [init.body] });
      }
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      addAssignment(node.left.text, node.right);
    }
    if (ts.isVariableDeclarationList(node) && node.declarations.length === 1) {
      // Destructured `const { readFileSync } = await import("node:fs")` (binding pattern as name).
      const declaration = node.declarations[0];
      if (declaration !== undefined && ts.isObjectBindingPattern(declaration.name) && declaration.initializer !== undefined) {
        const init = declaration.initializer;
        const unwrapped = ts.isAwaitExpression(init) ? init.expression : init;
        if (
          ts.isCallExpression(unwrapped) &&
          unwrapped.expression.kind === ts.SyntaxKind.ImportKeyword &&
          unwrapped.arguments.length === 1
        ) {
          const spec = stringLiteralText(unwrapped.arguments[0]);
          if (spec !== null && FS_MODULES.has(spec)) {
            for (const el of declaration.name.elements) {
              if (ts.isBindingElement(el) && ts.isIdentifier(el.name)) {
                const prop = el.propertyName;
                const imported = prop !== undefined && (ts.isIdentifier(prop) || ts.isStringLiteral(prop) || ts.isNumericLiteral(prop))
                  ? prop.text
                  : el.name.text;
                if (FS_READ_FUNCTIONS.has(imported)) {
                  fsLocalNames.add(el.name.text);
                }
              }
            }
          }
        }
      }
    }
    ts.forEachChild(node, visitCollect);
  };
  visitCollect(source);

  const literalText = (node: ts.Node): string | null => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    return null;
  };

  const evalExpr = (node: ts.Node): Set<string> => {
    const out = new Set<string>();
    const addAll = (values: Iterable<string>): void => {
      for (const value of values) out.add(value);
    };
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const raw = node.text;
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(raw) && !/^(?:packages|apps|tools|docs)\//u.test(raw)) return out;
      if (/^(?:packages|apps|tools|docs)\//u.test(raw)) addAll([normalizeRelPath(raw)]);
      else addAll([appendPathSegments(testDir, raw)]);
      return out;
    }
    const normalizeTemplateValue = (value: string): string => {
      if (/^(?:packages|apps|tools|docs)\//u.test(value)) return normalizeRelPath(value);
      if (value.startsWith("./") || value.startsWith("../")) return appendPathSegments(testDir, value);
      return value;
    };
    if (ts.isTemplateExpression(node)) {
      let combined = node.head.text;
      let complete = true;
      for (const span of node.templateSpans) {
        const values = evalExpr(span.expression);
        if (values.size === 0) {
          complete = false;
          break;
        }
        // Multi-valued substitutions: keep every combination (small in practice).
        const next = new Set<string>();
        for (const value of values) next.add(combined + value + span.literal.text);
        // Collapse to the first combination's prefix family via the shared prefix.
        combined = [...next].sort()[0] ?? combined;
        if (next.size > 1) {
          for (const value of next) out.add(normalizeTemplateValue(value));
          return out;
        }
      }
      if (complete) out.add(normalizeTemplateValue(combined));
      else if (combined.startsWith("packages/") || combined.startsWith("apps/")) out.add(normalizeRelPath(combined));
      return out;
    }
    if (ts.isIdentifier(node)) {
      if (node.text === "__dirname") addAll([testDir]);
      addAll(identValues.get(node.text) ?? []);
      addAll(paramValues.get(node.text) ?? []);
      if (arrayLiteralNames.has(node.text)) addAll(arrayElements.get(node.text) ?? []);
      return out;
    }
    if (ts.isPropertyAccessExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        if (node.name.text === "url") addAll([filePosix]);
        else if (node.name.text === "dirname") addAll([testDir]);
      }
      return out;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = evalExpr(node.left);
      const right = evalExpr(node.right);
      for (const l of left) {
        for (const r of right) {
          const combined = l + r;
          if (combined.startsWith("./") || combined.startsWith("../")) out.add(appendPathSegments(testDir, combined));
          else if (/^(?:packages|apps|tools|docs)\//u.test(combined)) out.add(normalizeRelPath(combined));
          else {
            // Left may be a repo-relative directory (no trailing slash): append as segments.
            out.add(combined.includes("/") ? normalizeRelPath(combined) : appendPathSegments(l, r));
          }
        }
      }
      if (left.size === 0 || right.size === 0) {
        for (const value of [...left, ...right]) {
          if (value.startsWith("packages/") || value.startsWith("apps/")) out.add(value);
        }
      }
      return out;
    }
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) {
      return evalExpr(node.expression);
    }
    if (ts.isAwaitExpression(node)) return evalExpr(node.expression);
    if (ts.isConditionalExpression(node)) {
      addAll(evalExpr(node.whenTrue));
      addAll(evalExpr(node.whenFalse));
      return out;
    }
    if (ts.isArrayLiteralExpression(node)) {
      for (const el of node.elements) addAll(evalExpr(el));
      return out;
    }
    if (ts.isElementAccessExpression(node)) {
      if (ts.isIdentifier(node.expression)) addAll(arrayElements.get(node.expression.text) ?? []);
      return out;
    }
    if (ts.isNewExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === "URL" && node.arguments !== undefined) {
        const [relArg, baseArg] = node.arguments;
        if (relArg === undefined) return out;
        const relRaw = literalText(relArg);
        const relValues = evalExpr(relArg);
        const baseValues =
          baseArg === undefined
            ? new Set<string>()
            : ts.isPropertyAccessExpression(baseArg) && baseArg.expression.kind === ts.SyntaxKind.ImportKeyword
              ? new Set([testDir])
              : evalExpr(baseArg);
        if (relRaw !== null) {
          if (baseArg === undefined) addAll([appendPathSegments(testDir, relRaw)]);
          else for (const base of baseValues) addAll([appendPathSegments(base, relRaw)]);
          if (baseValues.size === 0 && baseArg !== undefined) {
            const resolved = appendPathSegments(testDir, relRaw);
            if (resolved.startsWith("packages/") || resolved.startsWith("apps/")) addAll([resolved]);
          }
        } else {
          for (const rel of relValues) {
            if (baseValues.size === 0) addAll([rel]);
            else for (const base of baseValues) addAll([appendPathSegments(base, rel)]);
          }
        }
      }
      return out;
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const calleeName = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : null;
      if (calleeName === "join" || calleeName === "resolve") {
        const isPathCombinator =
          ts.isIdentifier(callee) ||
          (ts.isPropertyAccessExpression(callee) &&
            (ts.isIdentifier(callee.expression) || ts.isPropertyAccessExpression(callee.expression)));
        if (isPathCombinator && !(calleeName === "resolve" && ts.isIdentifier(callee) && functionsByName.has(callee.text))) {
          return evalPathJoin(node.arguments);
        }
      }
      if (calleeName === "dirname" && node.arguments.length >= 1) {
        for (const value of evalExpr(node.arguments[0] as ts.Expression)) out.add(dirnameRel(value));
        return out;
      }
      if (calleeName === "fileURLToPath" && node.arguments.length >= 1) {
        return evalExpr(node.arguments[0] as ts.Expression);
      }
      if ((calleeName === "replace" || calleeName === "replaceAll" || calleeName === "toString") && ts.isPropertyAccessExpression(callee)) {
        return evalExpr(callee.expression);
      }
      if ((calleeName === "shift" || calleeName === "pop") && ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
        addAll(arrayElements.get(callee.expression.text) ?? []);
        return out;
      }
      if (
        (calleeName === "map" || calleeName === "filter" || calleeName === "flatMap") &&
        ts.isPropertyAccessExpression(callee)
      ) {
        const callback = node.arguments[0];
        if (callback !== undefined && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
          if (ts.isBlock(callback.body)) {
            const exprs: ts.Expression[] = [];
            collectReturns(callback.body, exprs);
            for (const expr of exprs) addAll(evalExpr(expr));
          } else {
            addAll(evalExpr(callback.body));
          }
        }
        return out;
      }
      if (calleeName !== null && functionsByName.has(calleeName)) {
        addAll(functionReturns.get(calleeName) ?? []);
      }
      return out;
    }
    return out;
  };

  function evalPathJoin(args: readonly ts.Expression[]): Set<string> {
    let current: Set<string | null> = new Set([null]);
    args.forEach((arg, index) => {
      const raw = literalText(arg) ?? allLiteralConcat(arg);
      const values = raw === null ? evalExpr(arg) : new Set<string>();
      const next = new Set<string | null>();
      for (const cur of current) {
        if (raw !== null) {
          if (cur === null) {
            if (index === 0) {
              next.add(
                /^(?:packages|apps|tools|docs)\//u.test(raw)
                  ? normalizeRelPath(raw)
                  : appendPathSegments(testDir, raw),
              );
            } else if (/^(?:packages|apps|tools)\//u.test(raw)) {
              next.add(normalizeRelPath(raw));
            } else {
              next.add(null);
            }
          } else {
            next.add(appendPathSegments(cur, raw));
          }
        } else if (values.size === 0) {
          next.add(cur);
        } else {
          for (const value of values) {
            if (cur === null || cur === "") next.add(value);
            else next.add(appendPathSegments(cur, value));
          }
        }
      }
      current = next;
    });
    const out = new Set<string>();
    for (const value of current) if (value !== null) out.add(value);
    return out;
  }

  function allLiteralConcat(node: ts.Node): string | null {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = allLiteralConcat(node.left);
      const right = allLiteralConcat(node.right);
      return left !== null && right !== null ? left + right : null;
    }
    return literalText(node);
  }

  const arrayElementValues = (node: ts.Node): Set<string> => {
    const out = new Set<string>();
    const addAll = (values: Iterable<string>): void => {
      for (const value of values) out.add(value);
    };
    if (ts.isArrayLiteralExpression(node)) {
      for (const el of node.elements) addAll(evalExpr(el));
      return out;
    }
    if (ts.isIdentifier(node)) {
      addAll(arrayElements.get(node.text) ?? []);
      if (out.size === 0) addAll(identValues.get(node.text) ?? []);
      return out;
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee)) {
        if (callee.name.text === "map" || callee.name.text === "filter" || callee.name.text === "flatMap") {
          return evalExpr(node);
        }
        if (callee.name.text === "entries" || callee.name.text === "keys" || callee.name.text === "values") {
          return arrayElementValues(callee.expression);
        }
      }
      if (ts.isIdentifier(callee) && functionsByName.has(callee.text)) {
        // Walk-style helpers return paths derived from their directory argument.
        for (const arg of node.arguments) addAll(evalExpr(arg));
        addAll(functionReturns.get(callee.text) ?? []);
        return out;
      }
      if (ts.isIdentifier(callee) && FS_READ_FUNCTIONS.has(callee.text)) {
        const first = node.arguments[0];
        if (first !== undefined) addAll(evalExpr(first));
        return out;
      }
      // `readdirSync(dir)` member form and other calls: approximate elements by the path argument.
      if (ts.isPropertyAccessExpression(callee) && FS_READ_FUNCTIONS.has(callee.name.text)) {
        const first = node.arguments[0];
        if (first !== undefined) addAll(evalExpr(first));
      }
      return out;
    }
    addAll(evalExpr(node));
    return out;
  };

  // Fixpoint: identifiers, array elements, parameters (call sites), loop
  // variables and function returns all feed each other within one file.
  for (let round = 0; round < 5; round += 1) {
    for (const [name, inits] of assignments) {
      for (const init of inits) {
        addValues(identValues, name, evalExpr(init));
        if (ts.isArrayLiteralExpression(init)) {
          for (const el of init.elements) addValues(arrayElements, name, evalExpr(el));
        } else if (ts.isIdentifier(init)) {
          addValues(arrayElements, name, arrayElements.get(init.text) ?? []);
        }
      }
    }
    const visitCalls = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isIdentifier(callee) && functionsByName.has(callee.text)) {
          const fn = functionsByName.get(callee.text);
          if (fn !== undefined) {
            fn.params.forEach((param, i) => {
              const arg = node.arguments[i];
              if (arg !== undefined) addValues(paramValues, param, evalExpr(arg));
            });
          }
        }
        if (ts.isPropertyAccessExpression(callee)) {
          const method = callee.name.text;
          if (method === "push" && ts.isIdentifier(callee.expression)) {
            for (const arg of node.arguments) addValues(arrayElements, callee.expression.text, evalExpr(arg));
          }
          if (["map", "filter", "flatMap", "forEach", "some", "every", "find"].includes(method)) {
            const callback = node.arguments[0];
            if (
              callback !== undefined &&
              (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) &&
              callback.parameters.length >= 1
            ) {
              const firstParam = callback.parameters[0];
              if (firstParam !== undefined && ts.isIdentifier(firstParam.name)) {
                addValues(paramValues, firstParam.name.text, arrayElementValues(callee.expression));
              }
            }
          }
        }
      }
      if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
        const init = node.initializer;
        if (ts.isVariableDeclarationList(init)) {
          for (const decl of init.declarations) {
            if (ts.isIdentifier(decl.name)) {
              addValues(paramValues, decl.name.text, arrayElementValues(node.expression));
            }
          }
        }
      }
      ts.forEachChild(node, visitCalls);
    };
    visitCalls(source);
    for (const [name, fn] of functionsByName) {
      for (const expr of fn.returnExprs) addValues(functionReturns, name, evalExpr(expr));
    }
  }

  const ownerPackageOfPath = (target: string): string | null => {
    let best: { dirRel: string; name: string } | null = null;
    for (const candidate of packageDirsRel) {
      if (target === candidate.dirRel || target.startsWith(`${candidate.dirRel}/`)) {
        if (best === null || candidate.dirRel.length > best.dirRel.length) best = candidate;
      }
    }
    return best?.name ?? null;
  };
  const isOwn = (target: string): boolean =>
    ownerDirRel !== null && (target === ownerDirRel || target.startsWith(`${ownerDirRel}/`));

  const appRootOf = (target: string): string | null => {
    const m = /^(apps\/[^/]+)(?:\/|$)/u.exec(target);
    return m?.[1] ?? null;
  };

  const violations: CrossPackageFsReadViolation[] = [];
  const seen = new Set<string>();
  const visitFsCalls = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      let fsName: string | null = null;
      if (ts.isIdentifier(callee) && (FS_READ_FUNCTIONS.has(callee.text) && (fsLocalNames.has(callee.text) || !functionsByName.has(callee.text)))) {
        fsName = callee.text;
      } else if (ts.isPropertyAccessExpression(callee) && FS_READ_FUNCTIONS.has(callee.name.text)) {
        fsName = callee.name.text;
      }
      const pathArg = node.arguments[0];
      if (fsName !== null && pathArg !== undefined) {
        const candidates = new Set<string>(evalExpr(pathArg));
        // Fallback: repo-rooted literals written inline in the argument subtree.
        const visitLiterals = (inner: ts.Node): void => {
          const raw = literalText(inner);
          if (raw !== null) {
            if (/^(?:packages|apps)\//u.test(raw)) candidates.add(normalizeRelPath(raw));
            else if (raw.startsWith("./") || raw.startsWith("../")) {
              const resolved = appendPathSegments(testDir, raw);
              if (resolved.startsWith("packages/") || resolved.startsWith("apps/")) candidates.add(resolved);
            }
          }
          ts.forEachChild(inner, visitLiterals);
        };
        visitLiterals(pathArg);
        for (const target of candidates) {
          if (target === "" || target.startsWith("apps/ui-xr/public/")) continue;
          if (isOwn(target)) continue;
          const targetPackage = ownerPackageOfPath(target);
          const targetAppRoot = appRootOf(target);
          // Only flag reads that land inside a recognized other workspace package or a
          // recognized other app root. This drops nonsense composed paths (e.g. a
          // pnpm-workspace.yaml walk that resolves to packages/packages/...) while still
          // catching real cross-package/app source reads.
          const inOtherKnownPackage = targetPackage !== null && (ownerDirRel === null || !target.startsWith(`${ownerDirRel}/`));
          const inOtherKnownApp =
            targetAppRoot !== null &&
            targetAppRoot.startsWith("apps/") &&
            (ownerDirRel === null || !(ownerDirRel === targetAppRoot || ownerDirRel.startsWith(`${targetAppRoot}/`))) &&
            // only accept app roots that correspond to real workspace apps (apps/<name> where
            // that dir exists as an app root in the scanned set) by requiring a known package dir
            // OR the path to be exactly/under a top-level apps/* that is not packages/apps noise.
            /^apps\/[a-z0-9-]+(?:\/|$)/u.test(target);
          if (!inOtherKnownPackage && !inOtherKnownApp) continue;
          const key = `${target}\u0000${fsName}`;
          if (seen.has(key)) continue;
          seen.add(key);
          violations.push({
            file: filePosix,
            targetPath: target,
            targetPackage,
            fsFunction: fsName,
            detail:
              `${filePosix}: ${fsName} reads ${target} outside its own package` +
              (ownerDirRel === null ? "" : ` (${ownerDirRel})`) +
              `; assert through the public interface, move the check into the owning package, or move a repo-wide invariant into architecture-rules`,
          });
        }
      }
    }
    ts.forEachChild(node, visitFsCalls);
  };
  visitFsCalls(source);
  return violations.sort((a, b) => a.targetPath.localeCompare(b.targetPath) || a.fsFunction.localeCompare(b.fsFunction));
}

/** Clause D scan of every test file under `apps/` and `packages/` (archunit package excluded). */
export function crossPackageFsReadsInTests(
  repoRoot: string = REPO_ROOT,
  packageDirsRel?: readonly { dirRel: string; name: string }[],
  testFilesAbs?: readonly string[],
): CrossPackageFsReadViolation[] {
  const dirsRel =
    packageDirsRel ??
    workspacePackages(repoRoot).map((pkg) => ({ dirRel: toPosix(repoRoot, pkg.dir), name: pkg.name }));
  const ownerOf = (fileRel: string): string | null => {
    let best: { dirRel: string; name: string } | null = null;
    for (const candidate of dirsRel) {
      if (fileRel === candidate.dirRel || fileRel.startsWith(`${candidate.dirRel}/`)) {
        if (best === null || candidate.dirRel.length > best.dirRel.length) best = candidate;
      }
    }
    return best?.dirRel ?? null;
  };
  let files: string[];
  if (testFilesAbs !== undefined) {
    files = [...testFilesAbs];
  } else {
    files = [];
    for (const root of ["apps", "packages"] as const) walk(join(repoRoot, root), files);
    files.sort();
  }
  const violations: CrossPackageFsReadViolation[] = [];
  for (const file of files) {
    const fileRel = toPosix(repoRoot, file);
    if (!fileRel.startsWith("apps/") && !fileRel.startsWith("packages/")) continue;
    if (!isTestFilePath(fileRel)) continue;
    if (fileRel.startsWith(CLAUSE_D_EXCLUDED_PREFIX)) continue;
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    violations.push(...findCrossPackageFsReadsInSource(fileRel, text, ownerOf(fileRel), dirsRel));
  }
  return violations.sort((a, b) => a.file.localeCompare(b.file) || a.targetPath.localeCompare(b.targetPath));
}

// ---------------------------------------------------------------------------
// Clause C1: tests reaching inside their own package
// ---------------------------------------------------------------------------

const SOURCE_EXTENSIONS = new Set(["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"]);

/**
 * Does one test source text import its own package's non-test source by relative path?
 * `fileRel` is the repo-relative test path and `ownerDirRel` the repo-relative directory
 * of its owning workspace package (`null` when unknown, never a violation). A relative
 * specifier counts when the path it names (as written, before extension probing) lands
 * inside `ownerDirRel` and is not another test file, a `*.test-support` file or a fixture
 * (`fixture` in the path), and names a source module (or an extensionless path, which
 * probes to one) rather than a JSON/asset import. Bare specifiers — including the
 * package's own name — never count. `vi.mock` / `vi.doMock` with a literal relative
 * specifier counts exactly like an import. Pure, fixture-tested in the archunit test.
 */
export function testReachesInsideOwnPackageInSource(
  fileRel: string,
  text: string,
  ownerDirRel: string | null,
): boolean {
  if (ownerDirRel === null) return false;
  const filePosix = fileRel.split(sep).join("/");
  if (!isTestFilePath(filePosix)) return false;
  const ownerDir = ownerDirRel.split(sep).join("/");
  const specReachesInside = (specifier: string): boolean => {
    if (!specifier.startsWith(".")) return false;
    const candidate = normalizeRelPath(
      dirnameRel(filePosix) === "" ? specifier : `${dirnameRel(filePosix)}/${specifier}`,
    );
    if (candidate === "" || candidate === filePosix) return false;
    if (candidate !== ownerDir && !candidate.startsWith(`${ownerDir}/`)) return false;
    if (isTestFilePath(candidate)) return false;
    if (candidate.includes(".test-support.") || /(?:^|\/)test-support\//u.test(candidate)) return false;
    if (/fixture/iu.test(candidate)) return false;
    const lastSegment = candidate.slice(candidate.lastIndexOf("/") + 1);
    const ext = /\.([a-z]+)$/iu.exec(lastSegment)?.[1]?.toLowerCase();
    if (ext !== undefined && !SOURCE_EXTENSIONS.has(ext)) return false;
    return true;
  };
  for (const statement of parseModuleStatements(text, filePosix)) {
    if (specReachesInside(statement.specifier)) return true;
  }
  const source = ts.createSourceFile(filePosix, text, ts.ScriptTarget.Latest, false, scriptKindFor(filePosix));
  let found = false;
  const visitMocks = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === "mock" || node.expression.name.text === "doMock") &&
      node.arguments.length >= 1
    ) {
      const specifier = stringLiteralText(node.arguments[0]);
      if (specifier !== null && specReachesInside(specifier)) found = true;
    }
    ts.forEachChild(node, visitMocks);
  };
  visitMocks(source);
  return found;
}

// ---------------------------------------------------------------------------
// Baseline + graph helpers (pure, fixture-tested)
// ---------------------------------------------------------------------------

/** One baseline row per line; blank lines and `#` comments are ignored. Sorted, deduped. */
export function parseBaselineRows(text: string): string[] {
  const rows = new Set<string>();
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    rows.add(trimmed);
  }
  return [...rows].sort();
}

export function formatBaselineRow(packageName: string, symbol: string): string {
  return `${packageName} | ${symbol}`;
}

/** Repo-relative path of the extracted-packages declaration the scan reads, when present. */
export const EXTRACTED_PACKAGES_REL_PATH =
  "packages/openclinxr-verification/architecture-rules/src/archunit-tests/public-interface-extracted-packages.json";

/** Repo-relative path of the shrink-only existing-packages manifest the scan reads, when present. */
export const EXISTING_PACKAGES_REL_PATH =
  "packages/openclinxr-verification/architecture-rules/src/archunit-tests/public-interface-existing-packages.json";

/** Repo-relative path of the shrink-only clause-C1 baseline the archunit test diffs against. */
export const TESTS_REACHING_INSIDE_BASELINE_REL_PATH =
  "packages/openclinxr-verification/architecture-rules/src/archunit-tests/public-interface-tests-reaching-inside.baseline.txt";

/**
 * Parse the extracted-packages declaration: `{ "extractedPackages": ["@scope/pkg", ...] }`
 * (a bare JSON array of names is also accepted). Sorted and deduped. Throws on malformed
 * input so the scan can report it as a declaration violation instead of silently
 * enforcing nothing.
 */
export function parseExtractedPackages(text: string): string[] {
  const parsed = JSON.parse(text) as unknown;
  const list = Array.isArray(parsed)
    ? parsed
    : parsed !== null && typeof parsed === "object"
      ? (parsed as { extractedPackages?: unknown }).extractedPackages
      : undefined;
  if (!Array.isArray(list) || list.some((value) => typeof value !== "string" || value === "")) {
    throw new Error(
      'extracted-packages declaration must be { "extractedPackages": ["<package-name>", ...] }',
    );
  }
  return [...new Set(list as string[])].sort();
}

export type ExistingPackagesManifest = {
  /** Workspace package names that existed at the baseline commit, sorted and deduped. */
  existingPackages: string[];
  /** Shrink-only ceiling on `existingPackages.length`, pinned to the baseline count. */
  packageCountCeiling: number;
};

/**
 * Parse the existing-packages manifest:
 * `{ "existingPackages": ["@scope/pkg", ...], "packageCountCeiling": <non-negative int>, ... }`.
 * Extra fields (`baselineCommit`, `notes`) are ignored. Sorted and deduped. Throws on
 * malformed input so the scan can report it instead of silently treating every
 * package as new (or none).
 */
export function parseExistingPackages(text: string): ExistingPackagesManifest {
  const parsed = JSON.parse(text) as unknown;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(
      'existing-packages manifest must be { "existingPackages": ["<package-name>", ...], "packageCountCeiling": <count> }',
    );
  }
  const record = parsed as { existingPackages?: unknown; packageCountCeiling?: unknown };
  const list = record.existingPackages;
  if (!Array.isArray(list) || list.some((value) => typeof value !== "string" || value === "")) {
    throw new Error(
      'existing-packages manifest must be { "existingPackages": ["<package-name>", ...], "packageCountCeiling": <count> }',
    );
  }
  const ceiling = record.packageCountCeiling;
  if (typeof ceiling !== "number" || !Number.isInteger(ceiling) || ceiling < 0) {
    throw new Error(
      `existing-packages manifest "packageCountCeiling" must be a non-negative integer — got ${JSON.stringify(ceiling)}`,
    );
  }
  return { existingPackages: [...new Set(list as string[])].sort(), packageCountCeiling: ceiling };
}

/**
 * Shrink-only growth check for the existing-packages manifest: a name count above the
 * pinned ceiling means a name was added to grandfather a new package. Returns the
 * violation detail, or `null` when the manifest has not grown. Pure, fixture-tested.
 */
export function existingPackagesGrowth(nameCount: number, ceiling: number): string | null {
  if (nameCount <= ceiling) return null;
  return (
    `existing-packages manifest lists ${nameCount} package(s), above its shrink-only ceiling of ${ceiling} ` +
    `(baseline 4ea1071b5 count); adding a name grandfathers a new package — remove the added name. ` +
    `New packages are strict automatically and need no manifest entry.`
  );
}

export type ExtractedViolationReason =
  | "declared-package-missing"
  | "declared-package-not-consumed-by-production"
  | "test-imports-internal-file"
  | "no-external-production-consumer"
  | "declaration-malformed"
  | "existing-packages-manifest-malformed"
  | "existing-packages-manifest-grew";

export type ExtractedViolation = {
  packageName: string;
  symbol: string | null;
  file: string | null;
  specifier: string | null;
  reason: ExtractedViolationReason;
  detail: string;
};

/**
 * Exact-set drift between the current violation rows and their shrink-only baseline:
 * `added` rows fail because they are new, `stale` rows fail because the baseline entry
 * no longer violates and must be removed in the same change that fixed it.
 */
export function baselineDrift(
  current: readonly string[],
  baseline: readonly string[],
): { added: string[]; stale: string[] } {
  const currentSet = new Set(current);
  const baselineSet = new Set(baseline);
  return {
    added: [...currentSet].filter((row) => !baselineSet.has(row)).sort(),
    stale: [...baselineSet].filter((row) => !currentSet.has(row)).sort(),
  };
}

export function fileCycleKey(cycle: readonly string[]): string {
  return cycle.join(" | ");
}

/**
 * Strongly connected components (Kosaraju, iterative so deep graphs cannot overflow the
 * stack) of size > 1, plus singletons with a self-edge. Each component is sorted and the
 * list is sorted by first element, so the result is deterministic for a given graph.
 */
export function stronglyConnectedComponents(
  graph: ReadonlyMap<string, readonly string[] | ReadonlySet<string>>,
): string[][] {
  const neighbors = new Map<string, string[]>();
  const nodes = new Set<string>();
  for (const [node, targets] of graph) {
    nodes.add(node);
    const sorted = [...new Set(targets)].sort();
    neighbors.set(node, sorted);
    for (const target of sorted) nodes.add(target);
  }
  for (const node of nodes) if (!neighbors.has(node)) neighbors.set(node, []);

  const visited = new Set<string>();
  const order: string[] = [];
  for (const start of [...nodes].sort()) {
    if (visited.has(start)) continue;
    const stack: { node: string; index: number }[] = [{ node: start, index: 0 }];
    visited.add(start);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      if (frame === undefined) break;
      const targets = neighbors.get(frame.node) ?? [];
      if (frame.index < targets.length) {
        const next = targets[frame.index] ?? "";
        frame.index += 1;
        if (!visited.has(next)) {
          visited.add(next);
          stack.push({ node: next, index: 0 });
        }
      } else {
        order.push(frame.node);
        stack.pop();
      }
    }
  }

  const reverse = new Map<string, string[]>();
  for (const node of nodes) reverse.set(node, []);
  for (const [node, targets] of neighbors) {
    for (const target of targets) reverse.get(target)?.push(node);
  }
  for (const list of reverse.values()) list.sort();

  const assigned = new Set<string>();
  const components: string[][] = [];
  for (let i = order.length - 1; i >= 0; i -= 1) {
    const start = order[i] ?? "";
    if (assigned.has(start)) continue;
    const component: string[] = [];
    const stack = [start];
    assigned.add(start);
    while (stack.length > 0) {
      const node = stack.pop() ?? "";
      component.push(node);
      for (const next of reverse.get(node) ?? []) {
        if (!assigned.has(next)) {
          assigned.add(next);
          stack.push(next);
        }
      }
    }
    component.sort();
    const selfLoop = component.length === 1 && (neighbors.get(component[0] ?? "") ?? []).includes(component[0] ?? "");
    if (component.length > 1 || selfLoop) components.push(component);
  }
  return components.sort((a, b) => (a[0] ?? "").localeCompare(b[0] ?? ""));
}

// ---------------------------------------------------------------------------
// Resolution context
// ---------------------------------------------------------------------------

type Origin = { file: string; name: string };

type WorkspaceContext = {
  repoRoot: string;
  packagesByName: Map<
    string,
    {
      name: string;
      dir: string;
      exportsKeys: string[];
      hasExports: boolean;
      entryFiles: Map<string, string>;
      deps: Set<string>;
    }
  >;
  packageDirsByLength: { dir: string; name: string }[];
  /** Entry file -> package names it is an entry of. */
  entryPackagesByFile: Map<string, Set<string>>;
  fileSet: Set<string>;
  records: Map<string, ModuleRecord>;
  exportsMemo: Map<string, Map<string, Origin>>;
  exportsInProgress: Set<string>;
};

function entryTarget(entry: unknown): string | null {
  if (typeof entry === "string") return entry;
  if (entry !== null && typeof entry === "object") {
    const record = entry as Record<string, unknown>;
    for (const key of ["openclinxr-source", "types", "import", "require", "default"]) {
      const value = record[key];
      if (typeof value === "string") return value;
    }
    for (const value of Object.values(record)) {
      const nested = entryTarget(value);
      if (nested !== null) return nested;
    }
  }
  return null;
}

function probeFile(base: string, fileSet: ReadonlySet<string>): string | null {
  if (fileSet.has(base)) return base;
  for (const ext of PROBE_EXTS) {
    if (fileSet.has(base + ext)) return base + ext;
  }
  for (const ext of PROBE_EXTS) {
    const index = join(base, `index${ext}`);
    if (fileSet.has(index)) return index;
  }
  return null;
}

function stripSourceExt(specifier: string): string {
  return specifier.replace(/\.(?:js|mjs|cjs|jsx|ts|tsx|mts|cts|json)$/u, "");
}

function ownerPackageOf(ctx: WorkspaceContext, absPath: string): string | null {
  for (const candidate of ctx.packageDirsByLength) {
    if (absPath === candidate.dir || absPath.startsWith(candidate.dir + sep)) return candidate.name;
  }
  return null;
}

type BareResolution = {
  packageName: string;
  packageDir: string;
  subpath: string;
  published: boolean;
  deep: boolean;
  file: string | null;
};

function publishedEntryFile(
  ctx: WorkspaceContext,
  pkgName: string,
  subpath: string,
): { published: boolean; file: string | null } {
  const pkg = ctx.packagesByName.get(pkgName);
  if (pkg === undefined) return { published: false, file: null };
  const key = subpath === "" ? "." : `.${subpath}`;
  if (!pkg.hasExports) {
    return key === "." ? { published: true, file: pkg.entryFiles.get(".") ?? null } : { published: false, file: null };
  }
  for (const candidate of [key, stripSourceExt(key)]) {
    const file = pkg.entryFiles.get(candidate);
    if (file !== undefined) return { published: true, file };
    if (pkg.exportsKeys.includes(candidate)) return { published: true, file: null };
  }
  // Wildcard entries (`./features/*.js`): published if the pattern matches.
  for (const wildcardKey of pkg.exportsKeys) {
    if (!wildcardKey.includes("*")) continue;
    const [pre = "", post = ""] = wildcardKey.split("*");
    for (const candidate of [key, stripSourceExt(key)]) {
      if (candidate.startsWith(pre) && candidate.endsWith(post) && candidate.length >= pre.length + post.length) {
        const mid = candidate.slice(pre.length, post === "" ? undefined : candidate.length - post.length);
        return { published: true, file: wildcardEntryFile(ctx, pkgName, wildcardKey, mid) };
      }
    }
  }
  return { published: false, file: null };
}

function wildcardEntryFile(ctx: WorkspaceContext, pkgName: string, wildcardKey: string, mid: string): string | null {
  const pkg = ctx.packagesByName.get(pkgName);
  if (pkg === undefined) return null;
  let manifest: { exports?: Record<string, unknown> };
  try {
    manifest = JSON.parse(readFileSync(join(pkg.dir, "package.json"), "utf8")) as typeof manifest;
  } catch {
    return null;
  }
  const target = entryTarget(manifest.exports?.[wildcardKey]);
  if (target === null) return null;
  const mapped = target.replaceAll("*", mid).replace(/^\.\/dist\//u, "./src/").replace(/\.d\.ts$/u, ".ts");
  const stripped = stripSourceExt(join(pkg.dir, mapped));
  return probeFile(stripped, ctx.fileSet) ?? probeFile(join(pkg.dir, mapped), ctx.fileSet);
}

function resolveBare(ctx: WorkspaceContext, specifier: string): BareResolution | null {
  if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("node:") || specifier.startsWith("#")) {
    return null;
  }
  const parts = specifier.split("/");
  const scoped = specifier.startsWith("@");
  const nameLength = scoped ? 2 : 1;
  const packageName = parts.slice(0, nameLength).join("/");
  const pkg = ctx.packagesByName.get(packageName);
  if (pkg === undefined) return null;
  const subpath = parts.length > nameLength ? `/${parts.slice(nameLength).join("/")}` : "";
  const deep = DEEP_SUBPATH.test(subpath);
  const published = publishedEntryFile(ctx, packageName, subpath);
  let file = published.file;
  if (file === null) {
    const asSrc = subpath.replace(/^\/(?:src|dist)\//u, "/src/");
    file =
      probeFile(stripSourceExt(join(pkg.dir, `.${asSrc}`)), ctx.fileSet) ??
      probeFile(stripSourceExt(join(pkg.dir, `.${subpath}`)), ctx.fileSet);
  }
  return {
    packageName,
    packageDir: pkg.dir,
    subpath,
    published: published.published,
    deep,
    file: file !== null && ctx.fileSet.has(file) ? file : null,
  };
}

function resolveSpecifier(
  ctx: WorkspaceContext,
  specifier: string,
  importerFile: string,
): { file: string | null; bare: BareResolution | null } {
  if (specifier.startsWith(".")) {
    const candidate = resolve(dirname(importerFile), specifier);
    const file =
      probeFile(stripSourceExt(candidate), ctx.fileSet) ?? probeFile(candidate, ctx.fileSet);
    return { file, bare: null };
  }
  const bare = resolveBare(ctx, specifier);
  return { file: bare?.file ?? null, bare };
}

/** Export map of one file: exported name -> origin, following re-exports (AST). */
function exportsOf(ctx: WorkspaceContext, file: string): Map<string, Origin> {
  const memo = ctx.exportsMemo.get(file);
  if (memo !== undefined) return memo;
  if (ctx.exportsInProgress.has(file)) return new Map();
  const record = ctx.records.get(file);
  if (record === undefined) return new Map();
  ctx.exportsInProgress.add(file);
  const out = new Map<string, Origin>();

  const localImports = new Map<string, Origin>();
  for (const statement of record.statements) {
    if (statement.kind !== "import") continue;
    const { file: target } = resolveSpecifier(ctx, statement.specifier, file);
    if (target === null) continue;
    const targetExports = exportsOf(ctx, target);
    for (const binding of statement.named) {
      localImports.set(binding.localOrExported, targetExports.get(binding.imported) ?? { file: target, name: binding.imported });
    }
    if (statement.defaultLocal !== null) {
      localImports.set(statement.defaultLocal, targetExports.get("default") ?? { file: target, name: "default" });
    }
    if (statement.namespaceLocal !== null) localImports.set(statement.namespaceLocal, { file: target, name: "*" });
  }

  for (const statement of record.statements) {
    if (statement.kind !== "export") continue;
    const { file: target } = resolveSpecifier(ctx, statement.specifier, file);
    if (target === null) continue;
    if (statement.star) {
      for (const [name, origin] of exportsOf(ctx, target)) {
        if (name !== "default") out.set(name, origin);
      }
    } else if (statement.namespaceLocal !== null) {
      out.set(statement.namespaceLocal, { file: target, name: "*" });
    } else {
      const targetExports = exportsOf(ctx, target);
      for (const binding of statement.named) {
        out.set(binding.localOrExported, targetExports.get(binding.imported) ?? { file: target, name: binding.imported });
      }
    }
  }

  for (const binding of record.localExports) {
    out.set(binding.localOrExported, localImports.get(binding.imported) ?? { file, name: binding.imported });
  }
  for (const name of record.declaredExports) out.set(name, { file, name });
  if (record.hasDefaultExport) out.set("default", { file, name: "default" });

  ctx.exportsInProgress.delete(file);
  ctx.exportsMemo.set(file, out);
  return out;
}

function originForImport(ctx: WorkspaceContext, targetFile: string, importedName: string): Origin {
  return exportsOf(ctx, targetFile).get(importedName) ?? { file: targetFile, name: importedName };
}

// ---------------------------------------------------------------------------
// The scan
// ---------------------------------------------------------------------------

export type TestOnlyExport = { packageName: string; symbol: string; testConsumers: string[] };
export type BareViolation = {
  file: string;
  specifier: string;
  targetPackage: string;
  reason: "deep-src-or-dist" | "unpublished-subpath";
};
export type PublicInterfaceScan = {
  /** Distinct (package, symbol) published rows the checker counted. */
  publishedCount: number;
  scannedFiles: number;
  testOnly: TestOnlyExport[];
  unused: { packageName: string; symbol: string }[];
  bareViolations: BareViolation[];
  /** `package -> imported package (file)` for imports the package's own package.json does not list. */
  undeclaredDependencies: string[];
  packageImportCycles: string[][];
  packageJsonCycles: string[][];
  fileCycles: string[][];
  /** Declared extracted (secondary) packages from the declaration file, sorted. */
  extractedPackages: string[];
  /** Workspace packages from the existing-packages manifest (baseline 4ea1071b5), sorted. */
  existingPackages: string[];
  /** The manifest's shrink-only count ceiling, or `null` when no usable manifest was read. */
  existingPackageCountCeiling: number | null;
  /**
   * Every package held to the strict recursive rules: declared extracted packages
   * union auto-new packages (under `packages/`, absent from the existing manifest).
   */
  strictPackages: string[];
  /** Recursive-rule violations for strict packages. Zero tolerance: no baseline. */
  extractedViolations: ExtractedViolation[];
  /** Clause D: cross-package filesystem source reads in tests. Zero tolerance: no baseline. */
  crossPackageFsReadViolations: CrossPackageFsReadViolation[];
  /**
   * Clause C1: repo-relative test files under `packages/` that import their own
   * package's non-test source by relative path (test-support/fixture/test targets
   * exempt), sorted. The archunit test diffs this against the shrink-only
   * `TESTS_REACHING_INSIDE_BASELINE_REL_PATH` baseline.
   */
  testsReachingInsideOwnPackage: string[];
};

function declaredDependencies(packageDir: string): Set<string> {
  const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as Record<
    "dependencies" | "devDependencies" | "peerDependencies",
    Record<string, string> | undefined
  >;
  return new Set(
    Object.keys({ ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies }),
  );
}

export function scanPublicInterfaces(repoRoot: string = REPO_ROOT): PublicInterfaceScan {
  const packages = workspacePackages(repoRoot);

  const files: string[] = [];
  for (const root of SCAN_ROOTS) walk(join(repoRoot, root), files);
  files.sort();
  const fileSet = new Set(files);

  const packagesByName: WorkspaceContext["packagesByName"] = new Map();
  const entryPackagesByFile = new Map<string, Set<string>>();
  for (const pkg of packages) {
    let manifest: { exports?: unknown; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; peerDependencies?: Record<string, string>; optionalDependencies?: Record<string, string> } = {};
    try {
      manifest = JSON.parse(readFileSync(join(pkg.dir, "package.json"), "utf8")) as typeof manifest;
    } catch {
      manifest = {};
    }
    const exportsValue = manifest.exports;
    const hasExports = exportsValue !== undefined && exportsValue !== null;
    const exportsKeys =
      typeof exportsValue === "string"
        ? ["."]
        : exportsValue !== null && typeof exportsValue === "object"
          ? Object.keys(exportsValue as Record<string, unknown>)
          : [];
    const entryFiles = new Map<string, string>();
    for (const entry of pkg.entries) {
      if (!entryFiles.has(entry.key)) entryFiles.set(entry.key, entry.file);
      const names = entryPackagesByFile.get(entry.file) ?? new Set<string>();
      names.add(pkg.name);
      entryPackagesByFile.set(entry.file, names);
    }
    const deps = new Set<string>();
    for (const field of DEP_FIELDS) {
      for (const dep of Object.keys(manifest[field] ?? {})) deps.add(dep);
    }
    packagesByName.set(pkg.name, { name: pkg.name, dir: pkg.dir, exportsKeys, hasExports, entryFiles, deps });
  }

  // Declared extracted (secondary) packages, when the declaration exists under this root.
  // Absent declaration = no extracted packages declared (temp fixtures may omit it).
  const extractedViolations: ExtractedViolation[] = [];
  let extractedPackages: string[] = [];
  const declarationAbs = join(repoRoot, EXTRACTED_PACKAGES_REL_PATH);
  if (existsSync(declarationAbs)) {
    try {
      extractedPackages = parseExtractedPackages(readFileSync(declarationAbs, "utf8"));
    } catch (error) {
      extractedViolations.push({
        packageName: "(declaration)",
        symbol: null,
        file: EXTRACTED_PACKAGES_REL_PATH,
        specifier: null,
        reason: "declaration-malformed",
        detail: error instanceof Error ? error.message : String(error),
      });
      extractedPackages = [];
    }
  }
  // Existing-packages manifest (shrink-only): workspace packages under `packages/`
  // absent from it are NEW and strict automatically, no declaration needed. Absent
  // or malformed manifest = no auto-strict packages (temp fixtures may omit it; the
  // archunit test asserts the real manifest exists, matches this scan, and is
  // within its ceiling, so deleting it cannot silently disable the rule there).
  let existingPackages: string[] = [];
  let existingPackageCountCeiling: number | null = null;
  let existingManifestUsable = false;
  const existingAbs = join(repoRoot, EXISTING_PACKAGES_REL_PATH);
  if (existsSync(existingAbs)) {
    try {
      const parsed = parseExistingPackages(readFileSync(existingAbs, "utf8"));
      existingPackages = parsed.existingPackages;
      existingPackageCountCeiling = parsed.packageCountCeiling;
      existingManifestUsable = true;
      const grew = existingPackagesGrowth(existingPackages.length, parsed.packageCountCeiling);
      if (grew !== null) {
        extractedViolations.push({
          packageName: "(existing-packages-manifest)",
          symbol: null,
          file: EXISTING_PACKAGES_REL_PATH,
          specifier: null,
          reason: "existing-packages-manifest-grew",
          detail: grew,
        });
      }
    } catch (error) {
      extractedViolations.push({
        packageName: "(existing-packages-manifest)",
        symbol: null,
        file: EXISTING_PACKAGES_REL_PATH,
        specifier: null,
        reason: "existing-packages-manifest-malformed",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const existingSet = new Set(existingPackages);
  const autoStrictPackages = existingManifestUsable
    ? packages
        .filter((pkg) => {
          const rel = toPosix(repoRoot, pkg.dir);
          return rel.startsWith("packages/") && !existingSet.has(pkg.name);
        })
        .map((pkg) => pkg.name)
    : [];
  const strictPackages = [...new Set([...autoStrictPackages, ...extractedPackages])].sort();
  const strictSet = new Set(strictPackages);

  const records = new Map<string, ModuleRecord>();
  for (const file of files) {
    records.set(file, parseModuleRecord(readFileSync(file, "utf8"), file));
  }

  const ctx: WorkspaceContext = {
    repoRoot,
    packagesByName,
    packageDirsByLength: packages
      .map((p) => ({ dir: p.dir, name: p.name }))
      .sort((a, b) => b.dir.length - a.dir.length),
    entryPackagesByFile,
    fileSet,
    records,
    exportsMemo: new Map(),
    exportsInProgress: new Set(),
  };

  // Published symbols: checker names per entry file (the ceiling test's instrument),
  // each followed through AST re-exports to its origin.
  const uniqueEntryFiles = [...new Set(packages.flatMap((p) => p.entryFiles))].sort();
  const checkerSets = checkerExportSets(uniqueEntryFiles, repoRoot);
  type PublishedRow = {
    packageName: string;
    symbol: string;
    origins: Set<string>;
  };
  const publishedRows = new Map<string, PublishedRow>();
  for (const pkg of packages) {
    for (const entry of pkg.entries) {
      for (const symbol of checkerSets.get(entry.file) ?? []) {
        const origin = exportsOf(ctx, entry.file).get(symbol) ?? { file: entry.file, name: symbol };
        const key = `${pkg.name}\u0000${symbol}`;
        const row = publishedRows.get(key) ?? { packageName: pkg.name, symbol, origins: new Set<string>() };
        row.origins.add(`${origin.file}\u0000${origin.name}`);
        publishedRows.set(key, row);
      }
    }
  }

  const consumersByOrigin = new Map<string, Map<string, { file: string; kind: "test" | "non-test" }>>();
  const addConsumer = (origin: Origin, importerFile: string): void => {
    if (origin.file === importerFile || origin.name === "*") return;
    const importerRel = toPosix(repoRoot, importerFile);
    const kind = isTestFilePath(importerRel) ? "test" : "non-test";
    const key = `${origin.file}\u0000${origin.name}`;
    const byConsumer = consumersByOrigin.get(key) ?? new Map<string, { file: string; kind: "test" | "non-test" }>();
    byConsumer.set(`${importerRel}\u0000${kind}`, { file: importerRel, kind });
    consumersByOrigin.set(key, byConsumer);
  };
  const addWildcardConsumers = (targetFile: string, importerFile: string): void => {
    for (const origin of exportsOf(ctx, targetFile).values()) addConsumer(origin, importerFile);
  };
  /** True when `file` is a publishing entry of the origin's own package. */
  const isOwnEntryPublishing = (file: string, originPackage: string | null): boolean =>
    originPackage !== null && (ctx.entryPackagesByFile.get(file)?.has(originPackage) ?? false);

  const bareViolations: BareViolation[] = [];
  const undeclaredDependencies = new Set<string>();
  const declaredByPackage = new Map(packages.map((pkg) => [pkg.name, declaredDependencies(pkg.dir)]));
  const productionGraph = new Map<string, Set<string>>();
  // Extracted-package tracking: non-test importer packages per extracted package
  // (declaration honesty, clause c) and test internal-import violations (clause a).
  const extractedProdConsumers = new Map<string, Set<string>>();
  const extractedTestImportSeen = new Set<string>();

  for (const file of files) {
    const record = records.get(file);
    if (record === undefined) continue;
    const importerRel = toPosix(repoRoot, file);
    const importerIsTest = isTestFilePath(importerRel);
    const importerPackage = ownerPackageOf(ctx, file);
    // Local names this file re-exports without a specifier (import-then-export pattern).
    const locallyReExported = new Set(record.localExports.map((b) => b.imported));

    for (const statement of record.statements) {
      const { file: target, bare } = resolveSpecifier(ctx, statement.specifier, file);

      if (bare !== null && importerPackage !== null && importerPackage !== bare.packageName) {
        if (declaredByPackage.get(importerPackage)?.has(bare.packageName) !== true) {
          undeclaredDependencies.add(`${importerPackage} -> ${bare.packageName} (${importerRel})`);
        }
      }
      if (bare !== null && importerPackage !== bare.packageName) {
        if (bare.deep) {
          bareViolations.push({ file: importerRel, specifier: statement.specifier, targetPackage: bare.packageName, reason: "deep-src-or-dist" });
        } else if (!bare.published) {
          bareViolations.push({ file: importerRel, specifier: statement.specifier, targetPackage: bare.packageName, reason: "unpublished-subpath" });
        }
      }

      // Strict (recursive) clauses (a) and (c): resolve the target package for
      // bare specifiers by name, for relative specifiers by candidate path (so an
      // unresolved relative internal import still counts as an internal attempt).
      const extractedTargetPackage =
        bare !== null
          ? bare.packageName
          : statement.specifier.startsWith(".")
            ? ownerPackageOf(ctx, resolve(dirname(file), statement.specifier))
            : null;
      if (extractedTargetPackage !== null && strictSet.has(extractedTargetPackage)) {
        if (!importerIsTest && importerPackage !== null && importerPackage !== extractedTargetPackage) {
          const consumers = extractedProdConsumers.get(extractedTargetPackage) ?? new Set<string>();
          consumers.add(importerPackage);
          extractedProdConsumers.set(extractedTargetPackage, consumers);
        }
        if (importerIsTest) {
          const kind = statement.specifier.startsWith(".")
            ? "relative"
            : bare !== null && (bare.deep || !bare.published)
              ? "bare-deep-or-unpublished"
              : null;
          if (kind !== null) {
            const dedupeKey = `${importerRel}\u0000${statement.specifier}\u0000${extractedTargetPackage}`;
            if (!extractedTestImportSeen.has(dedupeKey)) {
              extractedTestImportSeen.add(dedupeKey);
              extractedViolations.push({
                packageName: extractedTargetPackage,
                symbol: null,
                file: importerRel,
                specifier: statement.specifier,
                reason: "test-imports-internal-file",
                detail:
                  kind === "relative"
                    ? "test imports a strict (new or declared extracted) package by relative path; test through the package name or a published exports subpath"
                    : "test imports a strict (new or declared extracted) package through a deep or unpublished bare specifier; test through the package name or a published exports subpath",
              });
            }
          }
        }
      }

      if (target !== null && target !== file) {
        if (!importerIsTest) {
          const edges = productionGraph.get(file) ?? new Set<string>();
          edges.add(target);
          productionGraph.set(file, edges);
        }
      }
      if (target === null) continue;

      if (statement.kind === "dynamic" || statement.kind === "side-effect") {
        addWildcardConsumers(target, file);
        continue;
      }

      if (statement.kind === "import") {
        if (statement.namespace) {
          addWildcardConsumers(target, file);
          continue;
        }
        for (const binding of statement.named) {
          const origin = originForImport(ctx, target, binding.imported);
          const originPackage = ownerPackageOf(ctx, origin.file);
          if (isOwnEntryPublishing(file, originPackage) && locallyReExported.has(binding.localOrExported)) continue;
          addConsumer(origin, file);
        }
        if (statement.defaultImport) {
          const origin = originForImport(ctx, target, "default");
          const originPackage = ownerPackageOf(ctx, origin.file);
          if (!(isOwnEntryPublishing(file, originPackage) && statement.defaultLocal !== null && locallyReExported.has(statement.defaultLocal))) {
            addConsumer(origin, file);
          }
        }
        continue;
      }

      // Export-from statements: publishing when this file is an entry of the origin's
      // package, consumption otherwise.
      if (statement.star) {
        const targetPackage = ownerPackageOf(ctx, target);
        if (!isOwnEntryPublishing(file, targetPackage)) addWildcardConsumers(target, file);
        continue;
      }
      if (statement.namespace) {
        const targetPackage = ownerPackageOf(ctx, target);
        if (!isOwnEntryPublishing(file, targetPackage)) addWildcardConsumers(target, file);
        continue;
      }
      for (const binding of statement.named) {
        const origin = originForImport(ctx, target, binding.imported);
        const originPackage = ownerPackageOf(ctx, origin.file);
        if (isOwnEntryPublishing(file, originPackage)) continue;
        addConsumer(origin, file);
      }
    }
  }

  bareViolations.sort((a, b) => a.file.localeCompare(b.file) || a.specifier.localeCompare(b.specifier));

  const testOnly: TestOnlyExport[] = [];
  const unused: { packageName: string; symbol: string }[] = [];
  for (const row of [...publishedRows.values()].sort(
    (a, b) => a.packageName.localeCompare(b.packageName) || a.symbol.localeCompare(b.symbol),
  )) {
    const consumers = new Map<string, { file: string; kind: "test" | "non-test" }>();
    for (const originKey of row.origins) {
      for (const [consumerKey, consumer] of consumersByOrigin.get(originKey) ?? []) consumers.set(consumerKey, consumer);
    }
    const list = [...consumers.values()];
    if (list.some((c) => c.kind === "non-test")) continue;
    if (list.some((c) => c.kind === "test")) {
      testOnly.push({
        packageName: row.packageName,
        symbol: row.symbol,
        testConsumers: [...new Set(list.map((c) => c.file))].sort(),
      });
    } else {
      unused.push({ packageName: row.packageName, symbol: row.symbol });
    }
  }

  // Strict clause (b): every published symbol of a strict package must have a
  // non-test consumer outside that package (`tools/` files have no owner package
  // and count as external). Zero tolerance — no baseline is consulted here.
  const pkgDirsRel = packages
    .map((p) => ({ dirRel: toPosix(repoRoot, p.dir), name: p.name }))
    .sort((a, b) => b.dirRel.length - a.dirRel.length);
  const ownerOfRel = (rel: string): string | null =>
    pkgDirsRel.find((c) => rel === c.dirRel || rel.startsWith(`${c.dirRel}/`))?.name ?? null;
  for (const row of [...publishedRows.values()].sort(
    (a, b) => a.packageName.localeCompare(b.packageName) || a.symbol.localeCompare(b.symbol),
  )) {
    if (!strictSet.has(row.packageName)) continue;
    const consumers = new Map<string, { file: string; kind: "test" | "non-test" }>();
    for (const originKey of row.origins) {
      for (const [consumerKey, consumer] of consumersByOrigin.get(originKey) ?? []) consumers.set(consumerKey, consumer);
    }
    const list = [...consumers.values()];
    const externalProd = list.filter((c) => c.kind === "non-test" && ownerOfRel(c.file) !== row.packageName);
    if (externalProd.length > 0) continue;
    const testFiles = [...new Set(list.filter((c) => c.kind === "test").map((c) => c.file))].sort();
    const internalProd = [...new Set(list.filter((c) => c.kind === "non-test").map((c) => c.file))].sort();
    extractedViolations.push({
      packageName: row.packageName,
      symbol: row.symbol,
      file: null,
      specifier: null,
      reason: "no-external-production-consumer",
      detail:
        testFiles.length > 0
          ? `only test consumers: ${testFiles.join(", ")}`
          : internalProd.length > 0
            ? `only consumers inside ${row.packageName}: ${internalProd.join(", ")}`
            : "no consumers at all",
    });
  }

  // Strict clause (c): the package must be consumed in production by another
  // package/app. Auto-new packages exist by construction; only a declared package
  // can be missing.
  for (const name of strictPackages) {
    if (!packagesByName.has(name)) {
      extractedViolations.push({
        packageName: name,
        symbol: null,
        file: EXTRACTED_PACKAGES_REL_PATH,
        specifier: null,
        reason: "declared-package-missing",
        detail: "declared extracted package does not exist in the workspace",
      });
    } else if ((extractedProdConsumers.get(name)?.size ?? 0) === 0) {
      extractedViolations.push({
        packageName: name,
        symbol: null,
        file: extractedPackages.includes(name) ? EXTRACTED_PACKAGES_REL_PATH : EXISTING_PACKAGES_REL_PATH,
        specifier: null,
        reason: "declared-package-not-consumed-by-production",
        detail:
          "no non-test file of another workspace package or app imports this strict (new or declared extracted) package; a new package with no production consumer fails",
      });
    }
  }
  extractedViolations.sort(
    (a, b) =>
      a.packageName.localeCompare(b.packageName) ||
      a.reason.localeCompare(b.reason) ||
      (a.symbol ?? "").localeCompare(b.symbol ?? "") ||
      (a.file ?? "").localeCompare(b.file ?? "") ||
      (a.specifier ?? "").localeCompare(b.specifier ?? ""),
  );

  const fileGraphRel = new Map<string, Set<string>>();
  for (const [from, targets] of productionGraph) {
    const relFrom = toPosix(repoRoot, from);
    fileGraphRel.set(relFrom, new Set([...(fileGraphRel.get(relFrom) ?? [])]));
    for (const target of targets) fileGraphRel.get(relFrom)?.add(toPosix(repoRoot, target));
  }
  const fileCycles = stronglyConnectedComponents(fileGraphRel);

  const packageGraph = new Map<string, Set<string>>();
  for (const [from, targets] of productionGraph) {
    const fromPackage = ownerPackageOf(ctx, from);
    if (fromPackage === null) continue;
    for (const target of targets) {
      const targetPackage = ownerPackageOf(ctx, target);
      if (targetPackage === null || targetPackage === fromPackage) continue;
      const edges = packageGraph.get(fromPackage) ?? new Set<string>();
      edges.add(targetPackage);
      packageGraph.set(fromPackage, edges);
    }
  }
  const packageImportCycles = stronglyConnectedComponents(packageGraph);

  const depsGraph = new Map<string, Set<string>>();
  for (const pkg of packagesByName.values()) {
    const edges = new Set([...pkg.deps].filter((dep) => dep !== pkg.name && packagesByName.has(dep)));
    if (edges.size > 0) depsGraph.set(pkg.name, edges);
  }
  const packageJsonCycles = stronglyConnectedComponents(depsGraph);

  const crossPackageFsReadViolations = crossPackageFsReadsInTests(
    repoRoot,
    packages.map((pkg) => ({ dirRel: toPosix(repoRoot, pkg.dir), name: pkg.name })),
    files,
  );

  // Clause C1: test files under `packages/` reaching into their own package's
  // non-test source by relative path (see `testReachesInsideOwnPackageInSource`).
  const testsReachingInsideOwnPackage: string[] = [];
  for (const file of files) {
    const rel = toPosix(repoRoot, file);
    if (!rel.startsWith("packages/") || !isTestFilePath(rel)) continue;
    const ownerDir = pkgDirsRel.find((c) => rel === c.dirRel || rel.startsWith(`${c.dirRel}/`))?.dirRel ?? null;
    if (ownerDir === null) continue;
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (testReachesInsideOwnPackageInSource(rel, text, ownerDir)) testsReachingInsideOwnPackage.push(rel);
  }
  testsReachingInsideOwnPackage.sort();

  return {
    publishedCount: publishedRows.size,
    scannedFiles: files.length,
    testOnly,
    unused,
    undeclaredDependencies: [...undeclaredDependencies].sort(),
    bareViolations,
    packageImportCycles,
    packageJsonCycles,
    fileCycles,
    extractedPackages,
    existingPackages,
    existingPackageCountCeiling,
    strictPackages,
    extractedViolations,
    crossPackageFsReadViolations,
    testsReachingInsideOwnPackage,
  };
}
