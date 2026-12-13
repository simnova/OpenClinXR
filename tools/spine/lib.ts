import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const REPO = process.cwd();

export function fail(message: string): never {
  throw new Error(message);
}

export function tmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export type RunResult = { code: number; output: string };

export function runCmd(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: Record<string, string> } = {},
): Promise<RunResult> {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd ?? REPO,
      env: { ...process.env, ...opts.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const keep = (chunk: Buffer) => {
      out += chunk.toString();
      if (out.length > 60_000) out = out.slice(-60_000);
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`timed out after ${timeoutMs}ms: ${cmd} ${args.join(" ")}\n${out.slice(-2000)}`));
    }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, output: out });
    });
  });
}

export function tailOf(output: string, lines = 25): string {
  return output.split("\n").slice(-lines).join("\n");
}

/** Read a .glb JSON chunk without any three.js dependency. */
export function readGlbJson(glbPath: string): Record<string, unknown> {
  const bytes = readFileSync(glbPath);
  if (bytes.readUInt32LE(0) !== 0x46546c67) fail(`not a glb: ${glbPath}`);
  const jsonLength = bytes.readUInt32LE(12);
  return JSON.parse(bytes.subarray(20, 20 + jsonLength).toString("utf8")) as Record<string, unknown>;
}

export function glbMeshNames(glbJson: Record<string, unknown>): string[] {
  const meshes = (glbJson["meshes"] ?? []) as Array<{ name?: unknown }>;
  return meshes.map((mesh) => (typeof mesh.name === "string" ? mesh.name : ""));
}

export type Check = {
  name: string;
  /** What goes wrong for a learner, faculty or the factory if this check is missing. */
  risk: string;
  run: () => Promise<void>;
  plant: () => Promise<void>;
};
