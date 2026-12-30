import { type ExecFileSyncOptions, execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, sep } from "node:path";

function checkoutRoot(from: string): string {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return from;
  }
}

/**
 * The checkout's own node_modules folders: npm packages install programs there,
 * and pnpm puts them first on PATH. One elsewhere is a tool someone installed on
 * the machine (GitHub's pnpm lives in ~/setup-pnpm/node_modules/.bin).
 */
function holdsPackagePrograms(dir: string, checkout: string): boolean {
  return dir.startsWith(checkout + sep) && dir.split(sep).includes("node_modules");
}

/**
 * The full path of an installed program, or undefined. Relative PATH entries
 * could run a file from the checkout, and its node_modules folders could run a
 * program an npm package placed under a system name such as git.
 */
export function programPath(name: string, path: string = process.env["PATH"] ?? "", cwd: string = process.cwd()): string | undefined {
  if (/[\\/]/u.test(name)) throw new Error(`${name} is a path, not a program name`);
  const checkout = checkoutRoot(cwd);
  for (const dir of path.split(delimiter)) {
    if (!isAbsolute(dir) || holdsPackagePrograms(dir, checkout)) continue;
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch {
      // Not in this folder.
    }
  }
  return undefined;
}

/** Run an installed program (git, ffmpeg, python3) and return what it printed. No shell reads the arguments. */
export function runProgram(name: string, args: readonly string[], options: Omit<ExecFileSyncOptions, "encoding" | "shell"> = {}): string {
  const file = programPath(name);
  if (file === undefined) throw new Error(`${name} is not installed in an absolute PATH folder outside this checkout`);
  // A script such as pnpm looks its own interpreter up on PATH, so that lookup gets the same folders.
  const env = { ...(options.env ?? process.env) };
  const checkout = checkoutRoot(process.cwd());
  env["PATH"] = (env["PATH"] ?? "").split(delimiter).filter((dir) => isAbsolute(dir) && !holdsPackagePrograms(dir, checkout)).join(delimiter);
  return execFileSync(file, [...args], { maxBuffer: 1 << 28, ...options, env, encoding: "utf8" });
}
