import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { affectedContext, type Check, fail, logMode, REPO, tmpDir } from "../lib.js";

const GAPS_FILE = join(REPO, "tools/spine/known-gaps.txt");
const PROGRESS_CAPTURE = "openclinxr/humanoid-vetting-captures/mpfb-peds-patient-child-front_lit.png";

function trackedFiles(): Set<string> {
  return new Set(execFileSync("git", ["ls-files"], { cwd: REPO, encoding: "utf8" }).split("\n").filter(Boolean));
}

const REF_RE = /(?:src|href|poster)\s*=\s*["']([^"'#]+?)(?:#[^"']*)?["']/gi;

export function findBreaks(pages: Array<{ path: string; html: string }>, tracked: Set<string>): string[] {
  const breaks: string[] = [];
  for (const { path, html } of pages) {
    const dir = dirname(path);
    const roots = dir === "docs/site/partials" ? [dir, "docs"] : [dir];
    for (const match of html.matchAll(REF_RE)) {
      const ref = match[1]?.trim() ?? "";
      if (!ref || /^(https?:|mailto:|data:|javascript:|#)/i.test(ref)) continue;
      const candidates = ref.startsWith("/")
        ? [normalize(join("docs", ref.slice(1))), normalize(ref.slice(1))]
        : roots.map((root) => normalize(join(root === "" ? "." : root, ref)));
      if (!candidates.some((candidate) => tracked.has(candidate) || existsSync(join(REPO, candidate)))) {
        breaks.push(`${path} -> ${ref}`);
      }
    }
  }
  return breaks;
}

function readGaps(): string[] {
  return readFileSync(GAPS_FILE, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("site:"));
}

export const siteCheck: Check = {
  name: "site",
  risk: "The public site links to a page or image that does not exist.",
  run: async () => {
    const ctx = affectedContext();
    logMode("site", "full", `repository-wide check always runs full${ctx.base ? ` (affected base=${ctx.base} does not narrow it)` : ""}`);
    const tracked = trackedFiles();
    const pages = execFileSync("git", ["ls-files", "docs"], { cwd: REPO, encoding: "utf8" })
      .split("\n")
      .filter((path) => path.endsWith(".html"))
      .map((path) => ({ path, html: readFileSync(join(REPO, path), "utf8") }));
    if (pages.length === 0) fail("no published pages found");
    if (!pages.some((page) => page.path === "docs/progress.html")) fail("docs/progress.html is not a published page");
    const progress = pages.find((page) => page.path === "docs/progress.html");
    if (!progress?.html.includes(PROGRESS_CAPTURE)) fail("progress.html lost its embedded capture");
    const gaps = new Set(readGaps());
    const breaks = findBreaks(pages, tracked);
    for (const violation of breaks) {
      if (!gaps.has(`site: ${violation}`)) fail(`unrecorded site break: ${violation}`);
    }
    for (const gap of gaps) {
      if (!breaks.includes(gap.slice("site: ".length))) fail(`stale site gap (fix or remove it): ${gap}`);
    }
    if (breaks.length > 0) console.log(`  site: ${breaks.length} known gaps reported, 0 new breaks`);
  },
  plant: async () => {
    // Planted break (PLAN Stage 1): the progress.html capture no longer resolves.
    const tracked = trackedFiles();
    const html = readFileSync(join(REPO, "docs/progress.html"), "utf8").replace(
      PROGRESS_CAPTURE,
      "openclinxr/humanoid-vetting-captures/removed-by-plant.png",
    );
    const dir = tmpDir("spine-site-plant-");
    const tempPage = join(dir, "progress.html");
    writeFileSync(tempPage, html);
    const breaks = findBreaks([{ path: "docs/progress.html", html: readFileSync(tempPage, "utf8") }], tracked);
    if (!breaks.some((violation) => violation.includes("removed-by-plant"))) {
      fail("removed progress.html capture was NOT caught");
    }
  },
};
