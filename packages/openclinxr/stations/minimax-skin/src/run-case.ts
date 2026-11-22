// CLI for the MiniMax H3 case skin station (design step order, CUJ 1).
//
//   tsx src/run-case.ts <caseId> <actorId> [--route A|B|D|both] [--max-usd 3] [--units a,b]
//                       [--control-only] [--run <runDir> --from <stage>] [--until <stage>]
//
// Route D stops after generate_D_turnaround unless --until says otherwise: the orchestrator
// grades the turnaround, records it (generate.py --route D --pick-turnaround <sha>) and resumes
// with --run <runDir> --from generate_D.
//   tsx src/run-case.ts <caseId> <actorId> --replay <runDir>
//
// Replay (CUJ 2, G4) rebuilds every composite column the run's run-report.json lists into
// <runDir>/replay/ from the recorded picks and warps, with MINIMAX_SKIN_REPLAY=1 and no key in
// any child, and compares each rebuilt file's sha256 with the report. It runs no generate,
// gates or Blender stage.
//
// Every stage is a subprocess with a 30 min timeout. Blender runs only through
// createLocalComputeServices (blender compute slot). OPENROUTER_API_KEY is removed from every
// child environment except the generate stage. A failed stage stops the run and writes
// run-report.json with the failing stage and its stderr tail.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { repoRoot } from "@openclinxr/factory-station-core/runner";
import { createLocalComputeServices } from "@openclinxr/service-local-compute/local";
import { type MinimaxSkinPlan, planMinimaxSkin, type Route } from "./plan.js";

const TOOL_REL = "tools/openclinxr/asset-pipeline/skin/minimax-h3";
const STAGE_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_BLENDER_53 = "/Applications/Blender-5.3.app/Contents/MacOS/Blender";

type StageRecord = { name: string; ok: boolean; seconds: number; stdoutLast?: string; stderrTail?: string };
type Stage = { name: string; run: () => Promise<{ code: number; stdout: string; stderr: string }> };

export type RunCaseArgs = {
  caseId: string;
  actorId: string;
  route: Route | "both";
  maxUsd?: number;
  controlOnly: boolean;
  runDir?: string;
  from?: string;
  until?: string;
  units?: string[];
  wear?: "underwear";
  replay?: string;
};

export function parseArgs(argv: string[]): RunCaseArgs {
  const positional: string[] = [];
  const out: Partial<RunCaseArgs> = { route: "both", controlOnly: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = (): string => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${a} needs a value`);
      i += 1;
      return v;
    };
    if (a === "--route") {
      const v = next();
      if (v !== "A" && v !== "B" && v !== "D" && v !== "both") throw new Error(`--route ${v}: expected A, B, D or both`);
      out.route = v;
    } else if (a === "--max-usd") out.maxUsd = Number(next());
    else if (a === "--control-only") out.controlOnly = true;
    else if (a === "--run") out.runDir = path.resolve(next());
    else if (a === "--from") out.from = next();
    else if (a === "--replay") out.replay = path.resolve(next());
    else if (a === "--until") out.until = next();
    else if (a === "--wear") {
      const v = next();
      if (v !== "underwear") throw new Error(`--wear ${v}: only underwear is allowed (unclothed turnarounds removed 2026-11-20)`);
      out.wear = v;
    } else if (a === "--units") out.units = next().split(",").filter((u) => u !== "");
    else if (a?.startsWith("--")) throw new Error(`unknown flag ${a}`);
    else if (a !== undefined) positional.push(a);
  }
  const [caseId, actorId] = positional;
  if (!caseId || !actorId) throw new Error("usage: run-case.ts <caseId> <actorId> [--route A|B|both] [--max-usd N] [--control-only] [--run <dir> --from <stage>]");
  if ((out.from === undefined) !== (out.runDir === undefined)) throw new Error("--run and --from go together");
  if (out.replay !== undefined && (out.runDir !== undefined || out.controlOnly)) throw new Error("--replay takes no --run, --from or --control-only");
  return { ...(out as RunCaseArgs), caseId, actorId };
}

export function storeRoot(root = repoRoot()): string {
  const env = process.env["MINIMAX_SKIN_STORE"];
  if (env !== undefined && env !== "") {
    if (!path.isAbsolute(env)) throw new Error("MINIMAX_SKIN_STORE must be absolute");
    return env;
  }
  return path.join(root, ".openclinxr-local", "minimax-skin-store");
}

/** Next run<N> under the actor dir; never reuses a non-empty directory. */
export function allocateRun(actorDir: string): string {
  mkdirSync(actorDir, { recursive: true });
  const used = readdirSync(actorDir)
    .map((d) => /^run(\d+)$/.exec(d)?.[1])
    .filter((d): d is string => d !== undefined)
    .map(Number);
  const dir = path.join(actorDir, `run${used.length === 0 ? 1 : Math.max(...used) + 1}`);
  mkdirSync(dir);
  return dir;
}

function childEnv(withKey: boolean, replay = false): Record<string, string | undefined> {
  return {
    MISE_EXEC_AUTO_INSTALL: "false",
    ...(withKey ? {} : { OPENROUTER_API_KEY: undefined }),
    ...(replay ? { MINIMAX_SKIN_REPLAY: "1" } : {}),
  };
}

/** Runs a station module (`<layer>.<module>`, e.g. "pipeline.regions") with the station root on PYTHONPATH. */
function runPython(root: string, module: string, args: string[], withKey: boolean, replay = false) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn("mise", ["exec", "-C", root, "--", "python3", "-m", module, ...args], {
      cwd: root,
      env: { ...process.env, ...childEnv(withKey, replay), PYTHONPATH: path.join(root, TOOL_REL) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), STAGE_TIMEOUT_MS).unref();
    child.stdout.on("data", (c: Buffer) => { stdout += c.toString("utf8"); });
    child.stderr.on("data", (c: Buffer) => { stderr += c.toString("utf8"); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }); });
  });
}

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function listFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const p = path.join(dir, name);
    if (dir === base && name === "replay") continue;
    if (statSync(p).isDirectory()) out.push(...listFiles(p, base));
    else if (name !== "run-report.json") out.push(path.relative(base, p));
  }
  return out;
}

export function stagesFor(plan: MinimaxSkinPlan, run: string, root: string, controlOnly: boolean): Stage[] {
  const blender = createLocalComputeServices({ cwd: root, env: childEnv(false) }).blender;
  const blenderBin = process.env["OPENCLINXR_BLENDER_53"] ?? DEFAULT_BLENDER_53;
  const blenderStage = (name: string, script: string, args: string[]): Stage => ({
    name,
    run: () => blender.run({
      label: `minimax-skin:${name}`,
      script: blenderBin,
      args: ["--background", "--factory-startup", "--python", path.join(root, TOOL_REL, script), "--", ...args],
      timeoutMs: STAGE_TIMEOUT_MS,
    }),
  });
  const py = (name: string, module: string, args: string[], withKey = false): Stage => ({
    name,
    run: () => runPython(root, module, args, withKey),
  });
  const phenotype = path.join(run, "base", "phenotype.json");
  const routes = controlOnly ? [] : plan.routes;
  const columns = [...routes.map((r) => `${r}=${path.join(run, `route-${r}`)}`), `control=${path.join(run, "control")}`];
  return [
    blenderStage("base_body", "blender/base_body.py", ["--phenotype", phenotype, "--out", path.join(run, "base")]),
    py("regions", "pipeline.regions", ["--run", run]),
    py("gates_columns", "pipeline.gates", ["--run", run, "--columns"]),
    py("composite_control", "pipeline.composite", ["--run", run, "--route", "control"]),
    ...(routes.includes("D")
      ? [blenderStage("turnaround", "blender/render_skin.py", [
          "--phenotype", phenotype, "--out", path.join(run, "turnaround"), "--skin", `control=${path.join(run, "control")}`,
          "--turnaround", "--res", "1024", "--wear", plan.turnaroundWear ?? "underwear",
        ])]
      : []),
    ...routes.flatMap((r) => [
      ...(r === "D"
        ? [
            py("generate_D_turnaround", "provider.generate", ["--run", run, "--route", "D", "--step", "turnaround"], true),
            py("generate_D", "provider.generate", ["--run", run, "--route", "D", "--step", "edits"], true),
          ]
        : [py(`generate_${r}`, "provider.generate", ["--run", run, "--route", r], true)]),
      py(`gates_${r}`, "pipeline.gates", ["--run", run, "--route", r]),
      py(`composite_${r}`, "pipeline.composite", ["--run", run, "--route", r]),
    ]),
    blenderStage("render", "blender/render_skin.py", [
      "--phenotype", phenotype, "--out", path.join(run, "renders"), ...columns.flatMap((c) => ["--skin", c]),
    ]),
    py("contact_sheet", "pipeline.contact_sheet", [
      "--renders", path.join(run, "renders"), "--columns", [...routes, "control"].join(","),
      "--out", path.join(run, "contact-sheet.png"),
    ]),
  ];
}

/** Recorded inputs a composite reads; linked, not copied, into <run>/replay. */
const REPLAY_INPUTS = ["plan.json", "base", "regions", "gates.json", "candidates"] as const;

export type ReplayReport = {
  run: string;
  ok: boolean;
  columns: string[];
  compared: number;
  mismatches: { file: string; recorded: string; rebuilt: string | null }[];
  callRecordsBefore: number;
  callRecordsAfter: number;
  stages: StageRecord[];
};

/** Composite columns the report lists: "control" and "route-<R>" directories with an .mhmat. */
export function replayColumns(files: Record<string, string>): string[] {
  const cols = new Set<string>();
  for (const rel of Object.keys(files)) {
    const m = /^(control|route-[ABD])\/[^/]+\.mhmat$/.exec(rel);
    if (m?.[1] !== undefined) cols.add(m[1]);
  }
  return [...cols].sort();
}

function countCalls(run: string): number {
  const dir = path.join(run, "calls");
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).length : 0;
}

export async function replayRun(run: string, owner: { caseId: string; actorId: string }, root = repoRoot()): Promise<ReplayReport> {
  const plan = JSON.parse(readFileSync(path.join(run, "plan.json"), "utf8")) as MinimaxSkinPlan;
  if (plan.caseId !== owner.caseId || plan.actorId !== owner.actorId) throw new Error(`${run} belongs to ${plan.caseId}/${plan.actorId}`);
  const recorded = JSON.parse(readFileSync(path.join(run, "run-report.json"), "utf8")) as { files: Record<string, string> };
  const columns = replayColumns(recorded.files);
  if (columns.length === 0) throw new Error(`${run}/run-report.json lists no composite column`);
  const out = path.join(run, "replay");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out);
  for (const name of REPLAY_INPUTS) {
    if (!existsSync(path.join(run, name))) throw new Error(`replay: ${run}/${name} missing`);
    symlinkSync(path.join(run, name), path.join(out, name));
  }
  const before = countCalls(run);
  const stages: StageRecord[] = [];
  let ok = true;
  for (const col of columns) {
    const route = col === "control" ? "control" : col.slice("route-".length);
    const t0 = Date.now();
    const r = await runPython(root, "pipeline.composite", ["--run", out, "--route", route], false, true);
    const rec: StageRecord = { name: `composite_${route}`, ok: r.code === 0, seconds: Math.round((Date.now() - t0) / 100) / 10 };
    if (r.code !== 0) rec.stderrTail = r.stderr.slice(-4000);
    stages.push(rec);
    if (!rec.ok) { ok = false; break; }
  }
  const mismatches: ReplayReport["mismatches"] = [];
  let compared = 0;
  for (const [rel, sha] of Object.entries(recorded.files)) {
    if (!columns.some((c) => rel.startsWith(`${c}/`))) continue;
    compared += 1;
    const p = path.join(out, rel);
    const rebuilt = existsSync(p) ? sha256(p) : null;
    if (rebuilt !== sha) mismatches.push({ file: rel, recorded: sha, rebuilt });
  }
  const after = countCalls(run) + countCalls(out);
  const report: ReplayReport = {
    run: path.basename(run),
    ok: ok && mismatches.length === 0 && after === before,
    columns,
    compared,
    mismatches,
    callRecordsBefore: before,
    callRecordsAfter: after,
    stages,
  };
  writeFileSync(path.join(out, "replay-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

export async function runCase(args: RunCaseArgs): Promise<{ ok: boolean; run: string; report: string }> {
  const root = repoRoot();
  const planned = planMinimaxSkin({
    caseId: args.caseId,
    actorId: args.actorId,
    route: args.route,
    ...(args.maxUsd === undefined ? {} : { maxUsd: args.maxUsd }),
    ...(args.units === undefined ? {} : { units: args.units }),
    ...(args.wear === undefined ? {} : { turnaroundWear: args.wear }),
  });
  if (planned.status === "issues") throw new Error(`plan refused:\n  ${planned.issues.join("\n  ")}`);
  const plan = planned.plan;
  let run: string;
  if (args.runDir !== undefined) {
    run = args.runDir;
    const recorded = JSON.parse(readFileSync(path.join(run, "plan.json"), "utf8")) as MinimaxSkinPlan;
    if (recorded.caseId !== plan.caseId || recorded.actorId !== plan.actorId) throw new Error(`${run} belongs to ${recorded.caseId}/${recorded.actorId}`);
    const same = (x: unknown, y: unknown): boolean => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
    if (!args.controlOnly && (!same(recorded.routes, plan.routes) || !same(recorded.units, plan.units) || !same(recorded.turnaroundWear, plan.turnaroundWear))) {
      throw new Error(`${run} was planned with routes ${JSON.stringify(recorded.routes)} units ${JSON.stringify(recorded.units ?? "all")}; pass the same --route and --units`);
    }
  } else {
    run = allocateRun(path.join(storeRoot(root), "minimax-skin-cases", plan.caseId, plan.actorId));
    writeFileSync(path.join(run, "plan.json"), `${JSON.stringify(plan, null, 2)}\n`);
    mkdirSync(path.join(run, "base"), { recursive: true });
    writeFileSync(path.join(run, "base", "phenotype.json"), `${JSON.stringify(plan.phenotype, null, 2)}\n`);
  }
  const stages = stagesFor(plan, run, root, args.controlOnly);
  const names = stages.map((s) => s.name).join(", ");
  const start = args.from === undefined ? 0 : stages.findIndex((s) => s.name === args.from);
  if (start < 0) throw new Error(`--from ${args.from}: stages are ${names}`);
  const untilName = args.until ?? (plan.routes.includes("D") && (args.from === undefined || args.from === "base_body") ? "generate_D_turnaround" : undefined);
  const end = untilName === undefined ? stages.length : stages.findIndex((s) => s.name === untilName) + 1;
  if (end <= 0) throw new Error(`--until ${untilName}: stages are ${names}`);
  const records: StageRecord[] = [];
  let ok = true;
  for (const stage of stages.slice(start, end)) {
    const t0 = Date.now();
    const r = await stage.run();
    const rec: StageRecord = { name: stage.name, ok: r.code === 0, seconds: Math.round((Date.now() - t0) / 100) / 10 };
    const last = r.stdout.trim().split("\n").at(-1);
    if (last) rec.stdoutLast = last.slice(0, 2000);
    if (r.code !== 0) rec.stderrTail = r.stderr.slice(-4000);
    records.push(rec);
    process.stderr.write(`[minimax-skin] ${stage.name} ${rec.ok ? "ok" : "FAILED"} ${rec.seconds}s\n`);
    if (!rec.ok) { ok = false; break; }
  }
  const files: Record<string, string> = {};
  for (const rel of listFiles(run)) {
    if (rel.endsWith(".npy")) continue;
    files[rel] = sha256(path.join(run, rel));
  }
  const report = path.join(run, "run-report.json");
  writeFileSync(report, `${JSON.stringify({ caseId: plan.caseId, actorId: plan.actorId, run: path.basename(run), ok, stages: records, files }, null, 2)}\n`);
  return { ok, run, report };
}

const invokedDirectly = process.argv[1] !== undefined && existsSync(process.argv[1]) && import.meta.url.endsWith(path.basename(process.argv[1]));
if (invokedDirectly) {
  const parsed = parseArgs(process.argv.slice(2));
  (parsed.replay !== undefined
    ? replayRun(parsed.replay, parsed).then((r) => ({ ok: r.ok, run: parsed.replay as string, report: path.join(parsed.replay as string, "replay", "replay-report.json") }))
    : runCase(parsed))
    .then((r) => {
      process.stdout.write(`${JSON.stringify(r)}\n`);
      process.exitCode = r.ok ? 0 : 1;
    })
    .catch((e: unknown) => {
      process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
      process.exitCode = 2;
    });
}
