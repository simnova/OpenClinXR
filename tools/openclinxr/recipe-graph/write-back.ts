/**
 * Write-back for the recipe-graph server: persist a UI param edit into the
 * case (.ts source, comment- and byte-preserving) or the recipe overrides
 * JSON. Reads everything, writes one span.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import * as ts from "typescript";

import type { ArgparseParam } from "./types.js";

export class WriteBackError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "WriteBackError";
    this.status = status;
  }
}

/** Positional args of the `actor(...)` builder (packages/.../builders.ts). */
const ACTOR_ARG_INDEX: Record<string, number> = {
  actorId: 0,
  role: 1,
  displayName: 2,
  demeanor: 3,
  hiddenFacts: 4,
  communicationProfile: 5,
  openingUtterance: 6,
};

function parsePointer(pointer: string): string[] {
  if (!pointer.startsWith("/")) {
    throw new WriteBackError(400, `pointer must start with "/": ${JSON.stringify(pointer)}`);
  }
  const segs = pointer
    .split("/")
    .slice(1)
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
  if (segs.length === 0 || segs.some((s) => s.length === 0)) {
    throw new WriteBackError(400, `pointer has no segments: ${JSON.stringify(pointer)}`);
  }
  return segs;
}

export function validateParamValue(
  param: Pick<ArgparseParam, "type" | "choices" | "repeatable">,
  value: unknown,
): void {
  const checkOne = (v: unknown): void => {
    if (param.choices != null && !param.choices.includes(v)) {
      throw new WriteBackError(
        400,
        `value ${JSON.stringify(v)} is not one of ${JSON.stringify(param.choices)}`,
      );
    }
    switch (param.type) {
      case "boolean":
        if (typeof v !== "boolean") throw new WriteBackError(400, `expected boolean, got ${JSON.stringify(v)}`);
        break;
      case "integer":
        if (typeof v !== "number" || !Number.isInteger(v)) {
          throw new WriteBackError(400, `expected integer, got ${JSON.stringify(v)}`);
        }
        break;
      case "number":
        if (typeof v !== "number" || !Number.isFinite(v)) {
          throw new WriteBackError(400, `expected number, got ${JSON.stringify(v)}`);
        }
        break;
      case "string":
      case "path":
      case "enum":
        if (typeof v !== "string") throw new WriteBackError(400, `expected string, got ${JSON.stringify(v)}`);
        break;
      default: {
        // Tool-specific converter: accept any JSON value, choices still enforced above.
        if (v === undefined || typeof v === "function" || typeof v === "symbol") {
          throw new WriteBackError(400, `value is not JSON-serializable`);
        }
        if (JSON.stringify(v) === undefined) throw new WriteBackError(400, `value is not JSON-serializable`);
        break;
      }
    }
  };
  if (Array.isArray(value)) {
    if (!param.repeatable) throw new WriteBackError(400, `param is not repeatable but value is an array`);
    value.forEach(checkOne);
    return;
  }
  checkOne(value);
}

type ActorRoot =
  | { kind: "literal"; literal: ts.ObjectLiteralExpression }
  | { kind: "call"; call: ts.CallExpression };

function actorCallId(call: ts.CallExpression): string | undefined {
  if (!ts.isIdentifier(call.expression) || call.expression.text !== "actor") return undefined;
  const first = call.arguments[0];
  if (first !== undefined && ts.isStringLiteralLike(first)) return first.text;
  return undefined;
}

function findActorRoot(sf: ts.SourceFile, actorId: string): ActorRoot {
  let literal: ts.ObjectLiteralExpression | undefined;
  let call: ts.CallExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      for (const p of node.properties) {
        if (ts.isSpreadAssignment(p) && ts.isCallExpression(p.expression)) {
          if (actorCallId(p.expression) === actorId && literal === undefined) literal = node;
        }
      }
    }
    if (ts.isCallExpression(node)) {
      if (
        actorCallId(node) === actorId &&
        (node.parent === undefined || !ts.isSpreadAssignment(node.parent)) &&
        call === undefined
      ) {
        call = node;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (literal !== undefined) return { kind: "literal", literal };
  if (call !== undefined) return { kind: "call", call };
  throw new WriteBackError(404, `actor "${actorId}" not found`);
}

function findProp(
  obj: ts.ObjectLiteralExpression,
  name: string,
): ts.PropertyAssignment | undefined {
  for (const p of obj.properties) {
    if (!ts.isPropertyAssignment(p)) continue;
    const n = p.name;
    if (ts.isIdentifier(n) && n.text === name) return p;
    if (ts.isStringLiteralLike(n) && n.text === name) return p;
  }
  return undefined;
}

type LeafTarget =
  | { kind: "replace"; node: ts.Expression }
  | { kind: "insert"; parent: ts.ObjectLiteralExpression; key: string }
  | { kind: "append"; call: ts.CallExpression };

function isLiteralish(node: ts.Expression): boolean {
  return (
    ts.isStringLiteralLike(node) ||
    ts.isNumericLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword ||
    ts.isPrefixUnaryExpression(node) ||
    ts.isArrayLiteralExpression(node) ||
    ts.isObjectLiteralExpression(node)
  );
}

/** Walk segs through nested object literals starting at `root`. */
function walkLiteral(
  root: ts.ObjectLiteralExpression,
  segs: string[],
): { kind: "replace"; node: ts.Expression } | { kind: "insert"; parent: ts.ObjectLiteralExpression; key: string } {
  let cur = root;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i] as string;
    const last = i === segs.length - 1;
    const prop = findProp(cur, seg);
    if (prop === undefined) {
      if (last) return { kind: "insert", parent: cur, key: seg };
      throw new WriteBackError(400, `pointer crosses a missing property "${seg}"`);
    }
    const init = prop.initializer;
    if (last) {
      if (!isLiteralish(init)) {
        throw new WriteBackError(
          400,
          `pointer target "${seg}" is a ${ts.SyntaxKind[init.kind]}, not an editable literal`,
        );
      }
      return { kind: "replace", node: init };
    }
    if (!ts.isObjectLiteralExpression(init)) {
      throw new WriteBackError(
        400,
        `pointer crosses a non-literal (${ts.SyntaxKind[init.kind]}) at "${seg}"`,
      );
    }
    cur = init;
  }
  throw new WriteBackError(400, `pointer resolves to an object, not a value`);
}

function resolveLeaf(root: ActorRoot, segs: string[]): LeafTarget {
  if (root.kind === "literal") return walkLiteral(root.literal, segs);
  const first = segs[0] as string;
  const idx = ACTOR_ARG_INDEX[first];
  if (idx === undefined) {
    throw new WriteBackError(
      400,
      `pointer crosses the actor() call at "${first}": not an object literal`,
    );
  }
  const arg = root.call.arguments[idx];
  if (arg === undefined) {
    if (segs.length === 1) return { kind: "append", call: root.call };
    throw new WriteBackError(400, `pointer crosses a missing actor() argument "${first}"`);
  }
  if (segs.length === 1) {
    if (!isLiteralish(arg)) {
      throw new WriteBackError(
        400,
        `pointer target "${first}" is a ${ts.SyntaxKind[arg.kind]}, not an editable literal`,
      );
    }
    return { kind: "replace", node: arg };
  }
  if (!ts.isObjectLiteralExpression(arg)) {
    throw new WriteBackError(
      400,
      `pointer crosses a non-literal (${ts.SyntaxKind[arg.kind]}) at "${first}"`,
    );
  }
  return walkLiteral(arg, segs.slice(1));
}

function insertIntoLiteral(
  text: string,
  obj: ts.ObjectLiteralExpression,
  key: string,
  json: string,
): string {
  const safeKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
  const entry = `${safeKey}: ${json}`;
  const props = obj.properties;
  if (props.length === 0) {
    const open = obj.getStart();
    return `${text.slice(0, open + 1)}${entry}${text.slice(open + 1)}`;
  }
  const last = props[props.length - 1];
  if (last === undefined) throw new WriteBackError(500, `unreachable empty tail`);
  const lastEnd = last.getEnd();
  let i = lastEnd;
  while (i < text.length && /\s/.test(text[i] as string)) i++;
  const hasComma = text[i] === ",";
  const multiline = text.slice(obj.getStart(), obj.getEnd()).includes("\n");
  if (!multiline) {
    if (hasComma) return `${text.slice(0, i + 1)} ${entry}${text.slice(i + 1)}`;
    return `${text.slice(0, lastEnd)}, ${entry}${text.slice(lastEnd)}`;
  }
  const lineStart = text.lastIndexOf("\n", last.getStart()) + 1;
  const indentMatch = /^\s*/.exec(text.slice(lineStart, last.getStart()));
  const indent = indentMatch !== null ? indentMatch[0] : "";
  if (hasComma) return `${text.slice(0, i + 1)}\n${indent}${entry}${text.slice(i + 1)}`;
  return `${text.slice(0, lastEnd)},\n${indent}${entry}${text.slice(lastEnd)}`;
}

function appendCallArg(text: string, call: ts.CallExpression, json: string): string {
  const args = call.arguments;
  const last = args[args.length - 1];
  if (last === undefined) {
    const close = call.getEnd() - 1;
    return `${text.slice(0, close)}${json}${text.slice(close)}`;
  }
  const end = last.getEnd();
  return `${text.slice(0, end)}, ${json}${text.slice(end)}`;
}

export type RecipeParamWritePlan = {
  file: string;
  kind: "case" | "override";
  pointer: string;
  before: unknown;
  after: unknown;
  oldText: string;
  newText: string;
};

function diffPath(file: string): string {
  return relative(process.cwd(), file).replaceAll("\\", "/");
}

/** Small line-based unified diff with three lines of context. */
export function unifiedDiff(file: string, oldText: string, newText: string): string {
  const path = diffPath(file);
  const oldLines = oldText.split("\n");
  const newLines = newText.split("\n");
  if (oldText.endsWith("\n")) oldLines.pop();
  if (newText.endsWith("\n")) newLines.pop();
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++;
  if (start === oldLines.length && start === newLines.length) return "";
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  const contextStart = Math.max(0, start - 3);
  const contextOldEnd = Math.min(oldLines.length, oldEnd + 3);
  const contextNewEnd = Math.min(newLines.length, newEnd + 3);
  const oldCount = contextOldEnd - contextStart;
  const newCount = contextNewEnd - contextStart;
  const oldStart = contextStart + 1;
  const newStart = contextStart + 1;
  const out = [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
    ...oldLines.slice(contextStart, start).map((line) => ` ${line}`),
    ...oldLines.slice(start, oldEnd).map((line) => `-${line}`),
    ...newLines.slice(start, newEnd).map((line) => `+${line}`),
    ...oldLines.slice(oldEnd, contextOldEnd).map((line) => ` ${line}`),
  ];
  return `${out.join("\n")}\n`;
}

export function planCaseParam(opts: {
  sourceFile: string;
  actorId: string;
  pointer: string;
  value: unknown;
  param?: Pick<ArgparseParam, "type" | "choices" | "repeatable">;
}): RecipeParamWritePlan {
  if (opts.param !== undefined) validateParamValue(opts.param, opts.value);
  const json = JSON.stringify(opts.value);
  if (json === undefined) throw new WriteBackError(400, `value is not JSON-serializable`);
  const oldText = readFileSync(opts.sourceFile, "utf8");
  const sf = ts.createSourceFile(opts.sourceFile, oldText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const segs = parsePointer(opts.pointer);
  const root = findActorRoot(sf, opts.actorId);
  const target = resolveLeaf(root, segs);
  const before = target.kind === "replace" ? evalLiteral(target.node) : undefined;
  let newText: string;
  if (target.kind === "replace") {
    newText = oldText.slice(0, target.node.getStart(sf)) + json + oldText.slice(target.node.getEnd());
  } else if (target.kind === "insert") {
    newText = insertIntoLiteral(oldText, target.parent, target.key, json);
  } else {
    newText = appendCallArg(oldText, target.call, json);
  }
  return { file: opts.sourceFile, kind: "case", pointer: opts.pointer, before, after: opts.value, oldText, newText };
}

export function writeCaseParam(opts: {
  sourceFile: string;
  actorId: string;
  pointer: string;
  value: unknown;
  param?: Pick<ArgparseParam, "type" | "choices" | "repeatable">;
}): { file: string; pointer: string } {
  const plan = planCaseParam(opts);
  writeFileSync(plan.file, plan.newText);
  return { file: plan.file, pointer: plan.pointer };
}

function evalLiteral(node: ts.Expression): unknown {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
    const operand = node.operand;
    if (ts.isNumericLiteral(operand)) return -Number(operand.text);
  }
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(evalLiteral);
  if (ts.isObjectLiteralExpression(node)) {
    const out: Record<string, unknown> = {};
    for (const p of node.properties) {
      if (!ts.isPropertyAssignment(p)) {
        throw new WriteBackError(400, `cannot read spread/computed property`);
      }
      const n = p.name;
      const key = ts.isIdentifier(n) ? n.text : ts.isStringLiteralLike(n) ? n.text : undefined;
      if (key === undefined) throw new WriteBackError(400, `cannot read computed property name`);
      out[key] = evalLiteral(p.initializer);
    }
    return out;
  }
  throw new WriteBackError(400, `cannot read non-literal (${ts.SyntaxKind[node.kind]})`);
}

/** Read an actor-relative pointer from case source text (tests, verification). */
export function readCaseValue(sourceText: string, actorId: string, pointer: string): unknown {
  const sf = ts.createSourceFile("case.ts", sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const segs = parsePointer(pointer);
  const root = findActorRoot(sf, actorId);
  const target = resolveLeaf(root, segs);
  if (target.kind !== "replace") throw new WriteBackError(400, `pointer does not resolve to a value`);
  return evalLiteral(target.node);
}

function sortKeysDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeysDeep);
  if (v !== null && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort((a, b) => Number(a > b) - Number(a < b))) {
      out[k] = sortKeysDeep((v as Record<string, unknown>)[k]);
    }
    return out;
  }
  return v;
}

const escapePointer = (s: string): string => s.replace(/~/g, "~0").replace(/\//g, "~1");

export function writeOverrideParam(opts: {
  overridesFile: string;
  actorId: string;
  stepId: string;
  dest: string;
  value: unknown;
  param?: Pick<ArgparseParam, "type" | "choices" | "repeatable">;
}): { file: string; pointer: string } {
  const plan = planOverrideParam(opts);
  mkdirSync(dirname(plan.file), { recursive: true });
  writeFileSync(plan.file, plan.newText);
  return { file: plan.file, pointer: plan.pointer };
}

export function planOverrideParam(opts: {
  overridesFile: string;
  actorId: string;
  stepId: string;
  dest: string;
  value: unknown;
  param?: Pick<ArgparseParam, "type" | "choices" | "repeatable">;
}): RecipeParamWritePlan {
  if (opts.param !== undefined) validateParamValue(opts.param, opts.value);
  if (JSON.stringify(opts.value) === undefined) {
    throw new WriteBackError(400, `value is not JSON-serializable`);
  }
  let oldText = "";
  let doc: Record<string, unknown> = {};
  if (existsSync(opts.overridesFile)) {
    let parsed: unknown;
    try {
      oldText = readFileSync(opts.overridesFile, "utf8");
      parsed = JSON.parse(oldText) as unknown;
    } catch {
      throw new WriteBackError(400, `overrides file is not valid JSON: ${opts.overridesFile}`);
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new WriteBackError(400, `overrides file is not a JSON object: ${opts.overridesFile}`);
    }
    doc = parsed as Record<string, unknown>;
  }
  const actors =
    doc["actors"] !== null && typeof doc["actors"] === "object" && !Array.isArray(doc["actors"])
      ? (doc["actors"] as Record<string, unknown>)
      : {};
  const forActor =
    actors[opts.actorId] !== null && typeof actors[opts.actorId] === "object" && !Array.isArray(actors[opts.actorId])
      ? (actors[opts.actorId] as Record<string, unknown>)
      : {};
  const forStep =
    forActor[opts.stepId] !== null && typeof forActor[opts.stepId] === "object" && !Array.isArray(forActor[opts.stepId])
      ? (forActor[opts.stepId] as Record<string, unknown>)
      : {};
  const before = forStep[opts.dest];
  forStep[opts.dest] = opts.value;
  forActor[opts.stepId] = forStep;
  actors[opts.actorId] = forActor;
  doc["actors"] = actors;
  doc["schema"] = "openclinxr.recipe-overrides.v1";
  const newText = `${JSON.stringify(sortKeysDeep(doc), null, 2)}\n`;
  const pointer = `/actors/${escapePointer(opts.actorId)}/${escapePointer(opts.stepId)}/${escapePointer(opts.dest)}`;
  return {
    file: opts.overridesFile,
    kind: "override",
    pointer,
    before,
    after: opts.value,
    oldText,
    newText,
  };
}
