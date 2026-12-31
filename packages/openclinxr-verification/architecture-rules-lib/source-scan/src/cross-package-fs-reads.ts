import { sep } from "node:path";
import ts from "typescript";
import {
  isTestFilePath,
  parseModuleStatements,
  scriptKindFor,
  stringLiteralText,
} from "./module-statements.js";

/**
 * Pure per-source-text clause C1/D detectors extracted from
 * architecture-rules `public-interfaces.ts` (RI11). Symbolic evaluation
 * only; no filesystem access.
 */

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
        combined = [...next].sort((a, b) => Number(a > b) - Number(a < b))[0] ?? combined;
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
            (targetAppRoot?.startsWith("apps/") ?? false) &&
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
