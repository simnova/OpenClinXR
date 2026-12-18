import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Core must not import verification (ArchUnit-style; surface S6).
 *
 * WHY. Verification depends on core, never the reverse, so verification can live
 * in a side-car package and core changes do not drag evidence code along. Two
 * clusters measured in S4 (`package-surface-2026-12-17/s4/analysis.md`) could not
 * be split because core called them: the `xr-humanoid-animation` evidence-writers
 * (called from `animation-loop.ts` runtime gaze/speech drives) and asset-registry's
 * scene-plan evidence/verification modules (consumed by core freeze/admission/
 * replay modules). S6 classified every symbol in both clusters (RESULT.md in the
 * S6 store): BEHAVIOUR symbols (a dialogue duration, an admission comparison that
 * refuses a stale frozen plan, a boot bundle gate) moved to core modules named for
 * what they do; EVIDENCE symbols (window evidence records, disk rehash verifier,
 * plan repair) are verification. This check pins that division.
 *
 * WHAT IS COUNTED, PRECISELY. A module is VERIFICATION when its repo-relative path
 * is in `VERIFICATION_MODULES` below — explicit paths, no fuzzy name matching.
 * CORE is any other non-test `.ts/.tsx` module under the same package's `src/`.
 * An edge is a static (`from "…"`, `export … from "…"`, side-effect `import "…"`)
 * or dynamic (`import("…")`) specifier in a core module that resolves — relative
 * specifiers by path (`.js` → `.ts/.tsx` probing), bare specifiers by package
 * name — to a verification module or verification package. Verification modules
 * importing core modules, and test files importing anything, are not edges: the
 * arrow verification → core is the arrangement this rule exists to produce.
 * The humanoid cluster lists both its pre-split paths (inside
 * `@openclinxr/xr-humanoid-animation`) and its side-car package paths
 * (`@openclinxr/xr-humanoid-animation-evidence`, moved in S6), so the rule held
 * RED on the pre-S6 tree and holds the side-car boundary after the move. The
 * asset-registry cluster stayed in-package (see the S6 RESULT for the
 * export-ceiling blocker on a package split); its list is its in-package paths.
 *
 * NOT TESTED: specifiers assembled at runtime, `require()` calls, and imports
 * through a `paths` alias that bypasses the package name (TypeScript and the
 * exports map enforce resolution there).
 */

export const VERIFICATION_MODULES: readonly string[] = [
  // xr-humanoid-animation evidence-writers (pre-split paths, RED before S6)
  "packages/openclinxr/xr-humanoid-animation/src/gaze-evidence.ts",
  "packages/openclinxr/xr-humanoid-animation/src/speech-evidence.ts",
  "packages/openclinxr/xr-humanoid-animation/src/mouth-gaze-pose-comparator-evidence.ts",
  // @openclinxr/xr-humanoid-animation-evidence side-car (post-split paths)
  "packages/openclinxr/xr-humanoid-animation-evidence/src/gaze-evidence.ts",
  "packages/openclinxr/xr-humanoid-animation-evidence/src/speech-evidence.ts",
  "packages/openclinxr/xr-humanoid-animation-evidence/src/mouth-gaze-pose-comparator-evidence.ts",
  "packages/openclinxr/xr-humanoid-animation-evidence/src/humanoid-animation-evidence-observer.ts",
  // asset-registry scene-plan evidence/verification remainder
  "packages/openclinxr/asset-registry/src/accepted-scene-plan-evidence-mod.ts",
  "packages/openclinxr/asset-registry/src/accepted-scene-plan-evidence.ts",
  "packages/openclinxr/asset-registry/src/scene-plan-disk-verification.ts",
  "packages/openclinxr/asset-registry/src/scene-plan-disk-verification-entry.ts",
] as const;

/** Core packages whose non-test sources must not reach the verification modules above. */
export const CORE_PACKAGE_DIRS: readonly string[] = [
  "packages/openclinxr/xr-humanoid-animation",
  "packages/openclinxr/asset-registry",
] as const;

/** Bare specifiers that are verification by package name (the S6 side-car). */
export const VERIFICATION_PACKAGES: readonly string[] = [
  "@openclinxr/xr-humanoid-animation-evidence",
] as const;

export type CoreVerificationEdge = { file: string; specifier: string; verificationModule: string };

export type CoreDoesNotImportVerificationConfig = {
  /** When supplied, scan only these in-memory sources (counterweight probes). */
  sources?: { file: string; text: string }[];
  workspaceRoot?: string;
};

const VERIFICATION_SET = new Set<string>(VERIFICATION_MODULES);
const SKIP_DIRS = new Set(["node_modules", "dist"]);
const TEST_FILE = /\.(?:test|spec)\.[cm]?tsx?$/u;

function findWorkspaceRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 12; i += 1) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    dir = dirname(dir);
  }
  throw new Error("workspace root (pnpm-workspace.yaml) not found");
}

function listCoreSourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.tsx?$/.test(entry.name) && !TEST_FILE.test(entry.name)) {
        out.push(relative(root, full).split("\\").join("/"));
      }
    }
  };
  for (const pkgDir of CORE_PACKAGE_DIRS) {
    const src = join(root, pkgDir, "src");
    if (existsSync(src)) walk(src);
  }
  return out;
}

function specifiersIn(text: string): string[] {
  const pattern = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(["'])([^"']+)\1/gu;
  return [...text.matchAll(pattern)].map((m) => m[2] ?? "");
}

/** Resolve a relative specifier to the repo-relative module path it names, or undefined. */
function resolveRelative(file: string, specifier: string): string | undefined {
  const base = posix.normalize(posix.join(posix.dirname(file), specifier));
  const candidates = [base];
  if (/\.[cm]?js$/u.test(base)) {
    const stem = base.replace(/\.[cm]?js$/u, "");
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`);
  } else if (!/\.[cm]?tsx?$/u.test(base)) {
    candidates.push(`${base}.ts`, `${base}.tsx`, `${base}/index.ts`);
  }
  return candidates.find((c) => VERIFICATION_SET.has(c));
}

function verificationTargetOf(file: string, specifier: string): string | undefined {
  if (specifier.startsWith(".")) return resolveRelative(file, specifier);
  for (const pkg of VERIFICATION_PACKAGES) {
    if (specifier === pkg || specifier.startsWith(`${pkg}/`)) return specifier;
  }
  return undefined;
}

/**
 * Every core → verification import edge. One row per offending specifier.
 */
export function coreImportsVerification(
  config?: CoreDoesNotImportVerificationConfig,
): CoreVerificationEdge[] {
  const edges: CoreVerificationEdge[] = [];
  const reportSource = (file: string, text: string): void => {
    if (VERIFICATION_SET.has(file) || TEST_FILE.test(file)) return;
    for (const specifier of specifiersIn(text)) {
      const target = verificationTargetOf(file, specifier);
      if (target !== undefined) edges.push({ file, specifier, verificationModule: target });
    }
  };
  if (config?.sources !== undefined) {
    for (const source of config.sources) reportSource(source.file, source.text);
    return edges;
  }
  const root = config?.workspaceRoot ?? findWorkspaceRoot();
  for (const rel of listCoreSourceFiles(root)) {
    reportSource(rel, readFileSync(join(root, rel), "utf8"));
  }
  return edges;
}

export function formatCoreImportsVerification(edges: readonly CoreVerificationEdge[]): string[] {
  return edges.map(
    (e) =>
      `${e.file}: imports ${e.specifier} (verification module ${e.verificationModule}) — core must not import verification; verification depends on core, never the reverse. Move the behaviour core needs into a core module named for what it does, and route evidence through the observer port core owns.`,
  );
}
