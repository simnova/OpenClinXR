import { sep } from "node:path";
import ts from "typescript";

/** Plain character order, the order `sort()` gives without a compare function. */
const byText = (a: string, b: string): number => {
  if (a === b) return 0;
  return a < b ? -1 : 1;
};

/**
 * Pure source-text scanning primitives extracted from architecture-rules
 * `public-interfaces.ts` (RI11): test-path classification and AST module
 * statement parsing. No filesystem access.
 */

export function isTestFilePath(repoRelativePath: string): boolean {
  const path = repoRelativePath.split(sep).join("/");
  return (
    /\.(?:test|spec)\.[cm]?tsx?$/u.test(path) ||
    /\.(?:test|spec)\.[cm]?jsx?$/u.test(path) ||
    /(?:^|\/)tests?\//u.test(path) ||
    /(?:^|\/)__tests__\//u.test(path)
  );
}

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

export type ModuleRecord = {
  statements: ModuleStatement[];
  /** Names declared and exported by this file itself (`export function foo`, ...). */
  declaredExports: string[];
  /** Local export blocks: `export { local as exported }` with no module specifier. */
  localExports: NamedBinding[];
  hasDefaultExport: boolean;
  /**
   * Local binding names referenced outside import/export declarations, sorted.
   * Computed only when the file has a local export block, so a file that imports
   * a name only to re-export it (`import {x}; export {x}`) reports no reference
   * to `x`, while a file that also calls or reads `x` does.
   */
  referencedLocalNames: string[];
  /**
   * For each declaration this file exports (directly or through a local export
   * block), the local names its signature refers to: parameter/return types
   * for functions, member types for classes and interfaces, the aliased type
   * for type aliases, and the annotation for variables. Bodies are excluded,
   * and a declaration never lists itself. A type named here is part of that
   * published declaration's surface, so a caller outside can need its name
   * even when no file imports it directly.
   */
  signatureTypesByExport: { exported: string; referenced: string[] }[];
};

export function scriptKindFor(fileName: string): ts.ScriptKind {
  if (fileName.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (fileName.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/u.test(fileName)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

export function stringLiteralText(node: ts.Node | undefined): string | null {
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

export function parseModuleRecord(text: string, fileName: string): ModuleRecord {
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

  const referencedLocalNames: string[] = [];
  if (localExports.length > 0) {
    const seen = new Set<string>();
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && !seen.has(node.text)) {
        seen.add(node.text);
        referencedLocalNames.push(node.text);
      }
      ts.forEachChild(node, visit);
    };
    for (const statement of source.statements) {
      if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) continue;
      visit(statement);
    }
    referencedLocalNames.sort(byText);
  }

  const localExportedNames = new Set(localExports.map((binding) => binding.imported));
  const collectTypeIdentifiers = (root: ts.Node | undefined, out: Set<string>): void => {
    if (root === undefined) return;
    const visit = (node: ts.Node | undefined): void => {
      if (node === undefined) return;
      if (ts.isIdentifier(node)) out.add(node.text);
      // Method/constructor/accessor bodies are behaviour, not signature:
      // walk only their parameter and return types.
      if (
        ts.isMethodDeclaration(node) ||
        ts.isConstructorDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node)
      ) {
        for (const parameter of node.parameters) visit(parameter.type);
        visit(node.type);
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(root);
  };
  const signatureTypesByExport: { exported: string; referenced: string[] }[] = [];
  for (const statement of source.statements) {
    const modifiers = ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : [];
    const directlyExported = modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const consider = (exportedName: string, referenced: Set<string>): void => {
      referenced.delete(exportedName);
      if (referenced.size > 0) {
        signatureTypesByExport.push({ exported: exportedName, referenced: [...referenced].sort(byText) });
      }
    };
    if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
      if (!directlyExported && !localExportedNames.has(statement.name.text)) continue;
      const referenced = new Set<string>();
      for (const parameter of statement.parameters) collectTypeIdentifiers(parameter.type, referenced);
      collectTypeIdentifiers(statement.type, referenced);
      for (const typeParameter of statement.typeParameters ?? []) {
        collectTypeIdentifiers(typeParameter.constraint, referenced);
        collectTypeIdentifiers(typeParameter.default, referenced);
      }
      consider(statement.name.text, referenced);
    } else if (
      (ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement)) &&
      statement.name !== undefined
    ) {
      if (!directlyExported && !localExportedNames.has(statement.name.text)) continue;
      const referenced = new Set<string>();
      collectTypeIdentifiers(statement, referenced);
      consider(statement.name.text, referenced);
    } else if (ts.isTypeAliasDeclaration(statement)) {
      if (!directlyExported && !localExportedNames.has(statement.name.text)) continue;
      const referenced = new Set<string>();
      collectTypeIdentifiers(statement.type, referenced);
      consider(statement.name.text, referenced);
    } else if (ts.isVariableStatement(statement) && directlyExported) {
      for (const declaration of statement.declarationList.declarations) {
        if (declaration.type === undefined) continue;
        const referenced = new Set<string>();
        collectTypeIdentifiers(declaration.type, referenced);
        if (ts.isIdentifier(declaration.name)) consider(declaration.name.text, referenced);
      }
    }
  }

  return { statements, declaredExports, localExports, hasDefaultExport, referencedLocalNames, signatureTypesByExport };
}

/** Every import/export/dynamic statement in one source text, from the AST. */
export function parseModuleStatements(text: string, fileName: string): ModuleStatement[] {
  return parseModuleRecord(text, fileName).statements;
}
