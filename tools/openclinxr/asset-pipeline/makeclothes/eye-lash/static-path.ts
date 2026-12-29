import { isAbsolute, relative, resolve, sep } from "node:path";

/** Resolve a request remainder under a served folder, or null when it leaves it. */
export function resolveInsideDir(baseDir: string, rest: string): string | null {
  if (rest.includes("\0") || rest.includes("\\")) return null;
  const file = resolve(baseDir, rest);
  const rel = relative(resolve(baseDir), file);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return file;
}
