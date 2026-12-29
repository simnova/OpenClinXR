import { isAbsolute, relative, resolve, sep } from "node:path";

/**
 * Path-segment safety for names that become file or folder names.
 *
 * The accepted shape is the one this package itself creates: job ids such as
 * asset-job-…, clip ids such as openclinxr_role_patient_guard_withdraw_rlq or a
 * hex content id, and request and scenario ids in the same plain alphabet.
 * Anything else — separators, dots, percent encodings, backslashes, NUL, or an
 * absolute path — is refused with a plain error. Names are never rewritten.
 */
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export function assertSafePathSegment(label: string, value: unknown): string {
  if (typeof value !== "string" || value.includes("\0") || !SAFE_SEGMENT.test(value)) {
    throw new Error(`${label} must be a plain name using letters, digits, underscores, and hyphens`);
  }
  return value;
}

export function isPathInsideDir(dir: string, file: string): boolean {
  const root = resolve(dir);
  const rel = relative(root, resolve(file));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Resolve segments under a directory, refusing any result that leaves it. */
export function resolvePathInsideDir(dir: string, ...segments: string[]): string {
  const root = resolve(dir);
  const target = resolve(root, ...segments);
  if (!isPathInsideDir(root, target)) {
    throw new Error("Refusing to write outside the asset generation sandbox");
  }
  return target;
}
