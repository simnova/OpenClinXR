import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  affectedContext,
  dependenciesClosure,
  fail,
  logMode,
  REPO,
  relevanceForTargets,
  runCmd,
  runTurboBuild,
  tailOf,
  workspacePackagesOrEmpty,
  type Check,
  type WorkspacePackage,
} from "../lib.js";

/** The hosted bundle's own package; its workspace imports are derived below, never listed. */
const API_PACKAGE = "@openclinxr/api";

/**
 * Files whose imports decide what the Azure bundles need built: the two bundle
 * entries (the Functions entry and the hosted server plus its MongoDB boot
 * entry) and the two smoke scripts that run the built bundles.
 */
const BUNDLE_ENTRY_FILES = [
  "apps/api/src/index.ts",
  "apps/api/src/server.ts",
  "tools/openclinxr/api-mongo-boot.ts",
  "apps/api/scripts/smoke-azure-bundle.ts",
  "apps/api/scripts/smoke-azure-node-bundle.ts",
];

/** Scopes that are workspace packages in this repo (the tsdown alwaysBundle scopes, plus the smoke-only memory mock). */
const WORKSPACE_SCOPES = ["@openclinxr/", "@cellix/"];
const WORKSPACE_LIB_SCOPE = /^@[\w-]+-lib\//;

function workspacePackageName(specifier: string): string | undefined {
  if (WORKSPACE_LIB_SCOPE.test(specifier)) return specifier.split("/").slice(0, 2).join("/");
  if (WORKSPACE_SCOPES.some((scope) => specifier.startsWith(scope))) return specifier.split("/").slice(0, 2).join("/");
  return undefined;
}

/** Workspace package names imported by the given sources, sorted and de-duplicated. */
export function workspaceSeedsFromSources(sources: readonly string[]): string[] {
  const seeds = new Set<string>([API_PACKAGE]);
  const specifierRe = /(?:\bfrom\s+|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)["']([^"']+)["']/g;
  for (const source of sources) {
    for (const match of source.matchAll(specifierRe)) {
      const name = workspacePackageName(match[1] ?? "");
      if (name !== undefined) seeds.add(name);
    }
  }
  return [...seeds].sort((a, b) => Number(a > b) - Number(a < b));
}

/** Seeds read from the bundle entries and smoke scripts on disk. */
export function bundleSeeds(): string[] {
  const sources = BUNDLE_ENTRY_FILES.map((file) => {
    try {
      return readFileSync(join(REPO, file), "utf8");
    } catch {
      return fail(`hosted-api: bundle entry ${file} is missing or unreadable; the hosted bundle cannot be built from it`);
    }
  });
  return workspaceSeedsFromSources(sources);
}

/** Packages whose `build` the bundle needs: the seeds' workspace dependency closure, minus the API package itself (its bundle builds are the smokes). */
export function hostedApiBuildTargets(packages: readonly WorkspacePackage[], seeds: readonly string[]): string[] {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg] as const));
  return [...dependenciesClosure(seeds, packages)]
    .filter((name) => name !== API_PACKAGE && (byName.get(name)?.scripts.includes("build") ?? false))
    .sort((a, b) => Number(a > b) - Number(a < b));
}

/** Whether a diff can affect the hosted bundle: a bundle entry or smoke script, or a package the bundle imports. */
export function hostedApiRelevant(changed: readonly string[], packages: readonly WorkspacePackage[], seeds: readonly string[]) {
  return relevanceForTargets([...changed], packages, seeds, {
    extraPrefixes: ["apps/api/", "tools/openclinxr/api-mongo-boot.ts"],
  });
}

async function runSmoke(smoke: string): Promise<void> {
  const result = await runCmd("pnpm", ["--filter", API_PACKAGE, "run", smoke], { timeoutMs: 1_200_000 });
  if (result.code !== 0) fail(`hosted-api: ${smoke} exited ${result.code}\n${tailOf(result.output, 40)}`);
  console.log(`  hosted-api: ${smoke} PASS`);
}

export const hostedApiCheck: Check = {
  name: "hosted-api",
  risk: "The hosted API bundle no longer starts, so it cannot be deployed.",
  run: async () => {
    const packages = workspacePackagesOrEmpty();
    if (packages.length === 0) fail("hosted-api: workspace graph unavailable (no package manifests read); refusing to guess what the bundle needs");
    const seeds = bundleSeeds();
    const ctx = affectedContext();
    if (ctx.base !== undefined && ctx.globalReason === undefined) {
      const rel = hostedApiRelevant(ctx.changed, packages, seeds);
      if (!rel.relevant) {
        logMode("hosted-api", "skipped", `base=${ctx.base} changed=${ctx.changed.length} ${rel.reason}`);
        return;
      }
      logMode("hosted-api", "affected", `base=${ctx.base} ${rel.reason}`);
    } else if (ctx.base !== undefined) {
      logMode("hosted-api", "full", `base=${ctx.base} global change ${ctx.globalReason}`);
    } else {
      logMode("hosted-api", "full", ctx.badBase ? `unusable affected base ${ctx.badBase}` : "no affected base");
    }
    const targets = hostedApiBuildTargets(packages, seeds);
    if (targets.length === 0) fail(`hosted-api: no workspace packages to build for the bundle (seeds: ${seeds.join(",")}); refusing to smoke an unbuilt bundle`);
    console.log(`  hosted-api: building ${targets.length} workspace packages the bundle imports`);
    await runTurboBuild(targets, "hosted-api");
    await runSmoke("smoke:azure");
    await runSmoke("smoke:azure-node");
  },
  plant: async () => {
    // (1) Import-derived seeds: the MongoDB boot entry's data-mongodb import is a seed even
    // though @openclinxr/api does not declare it; third-party and relative imports are not.
    const seeds = workspaceSeedsFromSources([
      `import { createMongoApiPersistenceSink } from "@openclinxr/data-mongodb";\nimport "@cellix/server-mongodb-memory-mock";\nimport { something } from "./relative.js";\nimport hono from "hono";\nimport { doc } from "@openclinxr/graphql/documents";`,
    ]);
    for (const expected of [API_PACKAGE, "@cellix/server-mongodb-memory-mock", "@openclinxr/data-mongodb", "@openclinxr/graphql"]) {
      if (!seeds.includes(expected)) fail(`seed derivation missed ${expected} (got ${seeds.join(",")})`);
    }
    if (seeds.some((seed) => seed === "hono" || seed.startsWith("."))) fail(`seed derivation took a non-workspace import (got ${seeds.join(",")})`);

    // (2) On the real workspace graph the build targets include data-mongodb and its closure,
    // exclude the API package itself, and skip only packages with no build script.
    const packages = workspacePackagesOrEmpty();
    if (packages.length === 0) fail("hosted-api plant: workspace graph unavailable");
    const realSeeds = bundleSeeds();
    if (!realSeeds.includes("@openclinxr/data-mongodb")) {
      fail(`hosted-api plant: bundle entries no longer import data-mongodb (seeds: ${realSeeds.join(",")}); update the plant fixture or the entries`);
    }
    const targets = hostedApiBuildTargets(packages, realSeeds);
    if (!targets.includes("@openclinxr/data-mongodb")) fail("hosted-api plant: data-mongodb is not a build target, so its dist could be missing at bundle time");
    if (targets.includes(API_PACKAGE)) fail("hosted-api plant: the API package must not be a turbo build target (the smokes build the bundles)");

    // (3) Relevance follows the same graph: a dependency change runs, an unrelated package does not.
    if (!hostedApiRelevant(["packages/openclinxr/data-mongodb/src/index.ts"], packages, realSeeds).relevant) {
      fail("hosted-api plant: a data-mongodb change was judged irrelevant");
    }
    if (!hostedApiRelevant(["tools/openclinxr/api-mongo-boot.ts"], packages, realSeeds).relevant) {
      fail("hosted-api plant: the MongoDB boot entry change was judged irrelevant");
    }
    const closure = dependenciesClosure(realSeeds, packages);
    const unrelated = packages.find((pkg) => !closure.has(pkg.name) && pkg.scripts.includes("build"));
    if (unrelated && hostedApiRelevant([`${unrelated.dir}/src/index.ts`], packages, realSeeds).relevant) {
      fail(`hosted-api plant: an unrelated package change (${unrelated.name}) was judged relevant`);
    }
    if (hostedApiRelevant(["docs/progress.html"], packages, realSeeds).relevant) {
      fail("hosted-api plant: a docs-only change was judged relevant");
    }

    // (4) The real server bundler configuration fails the build on an unresolved workspace
    // import, and still builds an entry whose only uninstalled import is an optional
    // third-party one the configuration already keeps external.
    const apiDir = join(REPO, "apps/api");
    const dir = mkdtempSync(join(apiDir, ".hosted-api-plant-"));
    try {
      const missingEntry = join(dir, "missing-workspace.ts");
      writeFileSync(missingEntry, 'import { plantedMissing } from "@openclinxr/definitely-missing-plant";\nconsole.log(plantedMissing);\n');
      const optionalEntry = join(dir, "optional-third-party.ts");
      writeFileSync(optionalEntry, 'import "bufferutil";\nconsole.log("hosted-api plant optional import");\n');
      const writeConfig = (name: string, entry: string): string => {
        const configPath = join(dir, name);
        writeFileSync(
          configPath,
          [
            'import { openClinXrAzureNodeTsdownConfig } from "../tsdown.server.config.ts";',
            `export default { ...openClinXrAzureNodeTsdownConfig, entry: ${JSON.stringify(entry)}, outDir: ${JSON.stringify(join(dir, `out-${name}`))} };`,
            "",
          ].join("\n"),
        );
        return relative(apiDir, configPath);
      };
      const missing = await runCmd("pnpm", ["exec", "tsdown", "--config-loader", "tsx", "-c", writeConfig("tsdown.missing.config.ts", missingEntry)], {
        cwd: apiDir,
        timeoutMs: 180_000,
      });
      if (missing.code === 0) fail("hosted-api plant: the bundler accepted an unresolved workspace import (it must fail the build)");
      if (!missing.output.includes("@openclinxr/definitely-missing-plant")) {
        fail(`hosted-api plant: the bundler failed for the wrong reason (expected the planted import named)\n${tailOf(missing.output, 20)}`);
      }
      const optional = await runCmd("pnpm", ["exec", "tsdown", "--config-loader", "tsx", "-c", writeConfig("tsdown.optional.config.ts", optionalEntry)], {
        cwd: apiDir,
        timeoutMs: 180_000,
      });
      if (optional.code !== 0) {
        fail(`hosted-api plant: an optional third-party import broke the build (exit ${optional.code})\n${tailOf(optional.output, 20)}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
};
