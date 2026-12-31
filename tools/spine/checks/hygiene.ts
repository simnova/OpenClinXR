import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { affectedContext, type Check, fail, KEPT_OUTPUT_CHARS, logMode, REPO, runCmd, tailOf } from "../lib.js";
import { parseChangedLines } from "../new-code-coverage.js";

/** Kinds knip.json marks "warn": many are older than this check, so only added lines are judged. */
const JUDGED_WHEN_ADDED = ["exports", "nsExports", "types", "nsTypes", "enumMembers", "namespaceMembers"] as const;

type Named = { name?: string; line?: number };
type KnipIssue = { file: string } & { [kind: string]: Named[] | string | undefined };

function named(issue: KnipIssue, kind: string): Named[] {
  const found = issue[kind];
  return Array.isArray(found) ? found : [];
}

/** Knip prints its report on one line; pnpm and knip's own hints may add others around it. */
export function knipIssues(output: string): KnipIssue[] {
  const line = output.split("\n").find((text) => text.startsWith('{"issues":'));
  if (line === undefined) fail(`hygiene: knip printed no report, so nothing was judged:\n${tailOf(output, 20)}`);
  return (JSON.parse(line) as { issues: KnipIssue[] }).issues;
}

/** Everything unused, except an export that was already there: those are only counted. */
export function knipFindings(issues: readonly KnipIssue[], added: ReadonlyMap<string, ReadonlySet<number>>): { refused: string[]; older: number } {
  const refused: string[] = [];
  let older = 0;
  for (const issue of issues) {
    for (const kind of Object.keys(issue)) {
      const whenAdded = (JUDGED_WHEN_ADDED as readonly string[]).includes(kind);
      for (const { name, line } of named(issue, kind)) {
        if (whenAdded && !(line !== undefined && added.get(issue.file)?.has(line))) older += 1;
        else refused.push(`${issue.file}${line === undefined ? "" : `:${line}`} unused or unresolved (${kind}): ${name ?? issue.file}`);
      }
    }
  }
  return { refused, older };
}

/** Lines added since the base; none without a base, where the pull request already judged them. */
async function addedLines(base: string | undefined): Promise<Map<string, Set<number>>> {
  if (base === undefined) return new Map();
  const diff = await runCmd("git", ["diff", "-U0", "--diff-filter=d", "--merge-base", base, "--", "*.ts", "*.tsx", "*.mts", "*.cts", "*.js", "*.jsx", "*.mjs", "*.cjs"], { timeoutMs: 120_000 });
  if (diff.code !== 0) fail(`hygiene: git diff against ${base} failed: ${tailOf(diff.output, 3)}`);
  if (diff.output.length >= KEPT_OUTPUT_CHARS) fail("hygiene: the diff is too long to judge; split the change");
  return parseChangedLines(diff.output);
}

async function lintProblem(): Promise<string | undefined> {
  const lint = await runCmd("pnpm", ["hygiene:biome"], { timeoutMs: 300_000 });
  return lint.code === 0 ? undefined : `pnpm hygiene:biome found lint errors:\n${tailOf(lint.output, 40)}`;
}

/** Stale knip.json entries fail here and not at commit: knip judges them correctly only in a built checkout. */
async function knipProblem(added: ReadonlyMap<string, ReadonlySet<number>>): Promise<string | undefined> {
  const knip = await runCmd("pnpm", ["exec", "knip", "--no-progress", "--reporter", "json", "--treat-config-hints-as-errors"], { timeoutMs: 300_000 });
  const { refused, older } = knipFindings(knipIssues(knip.output), added);
  console.log(`hygiene: ${older} older unused exports, not judged`);
  if (refused.length > 0) return `knip found ${refused.length} problem(s):\n${refused.slice(0, 40).join("\n")}`;
  return knip.code === 0 ? undefined : "knip.json has stale entries; run pnpm exec knip --no-progress to list them";
}

/** E18e reads only manifests and takes over a minute, so an unchanged set of them is not read again. */
async function dependencyProblem(changed: readonly string[] | null): Promise<string | undefined> {
  if (changed !== null && !changed.some((path) => /(?:^|\/)package\.json$|^pnpm-(?:lock|workspace)\.yaml$/u.test(path))) return undefined;
  const e18e = await runCmd("pnpm", ["hygiene:e18e:analyze"], { timeoutMs: 300_000 });
  return e18e.code === 0 ? undefined : `pnpm hygiene:e18e:analyze found dependency errors:\n${tailOf(e18e.output, 40)}`;
}

export const hygieneCheck: Check = {
  name: "hygiene",
  risk: "Lint errors, dead files and unused dependencies pile up because only the commit hook looked for them.",
  run: async () => {
    const { base, changed } = affectedContext();
    logMode("hygiene", base ? "affected" : "full", base ? "whole tree linted; exports judged on added lines; dependencies when a manifest changed" : "no base; older unused exports are counted only");
    const added = await addedLines(base);
    const problems = [await lintProblem(), await knipProblem(added), await dependencyProblem(base === undefined ? null : changed)].filter((text) => text !== undefined);
    if (problems.length > 0) fail(problems.join("\n"));
  },
  plant: async () => {
    const unused = "tools/spine/planted-unused.ts";
    const user = "tools/spine/planted-user.test.ts";
    writeFileSync(join(REPO, unused), 'export const used = ["b", "a"].sort();\nexport const plantedExport = 1;\n');
    writeFileSync(join(REPO, user), 'import { used } from "./planted-unused.js";\nconsole.log(used);\n');
    try {
      if (!(await lintProblem())?.includes("planted-unused")) fail("hygiene plant: the bare text sort was not reported");
      if (!(await knipProblem(new Map([[unused, new Set([1, 2])]])))?.includes("plantedExport")) fail("hygiene plant: the new unused export was not reported");
      rmSync(join(REPO, user));
      if (!(await knipProblem(new Map()))?.includes(`${unused} unused or unresolved (files)`)) fail("hygiene plant: the unused TypeScript file was not reported");
    } finally {
      rmSync(join(REPO, unused), { force: true });
      rmSync(join(REPO, user), { force: true });
    }
  },
};
