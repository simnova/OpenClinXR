import { describe, expect, it } from "vitest";
import { dependenciesClosure, workspacePackages, type WorkspacePackage } from "../lib.js";
import { bundleSeeds, hostedApiBuildTargets, hostedApiRelevant, workspaceSeedsFromSources } from "./hosted-api.js";

const api: WorkspacePackage = {
  name: "@openclinxr/api",
  dir: "apps/api",
  dependencies: ["@openclinxr/rest"],
  scripts: ["build", "smoke:azure"],
};
const rest: WorkspacePackage = { name: "@openclinxr/rest", dir: "packages/openclinxr/rest", dependencies: [], scripts: ["build"] };
const dataMongodb: WorkspacePackage = {
  name: "@openclinxr/data-mongodb",
  dir: "packages/openclinxr/data-mongodb",
  dependencies: ["@openclinxr/rest"],
  scripts: ["build"],
};
const sourceOnly: WorkspacePackage = {
  name: "@openclinxr/source-only",
  dir: "packages/openclinxr/source-only",
  dependencies: [],
  scripts: ["test"],
};
const unrelated: WorkspacePackage = {
  name: "@openclinxr/unrelated",
  dir: "packages/openclinxr/unrelated",
  dependencies: [],
  scripts: ["build"],
};
const PACKAGES: WorkspacePackage[] = [api, rest, dataMongodb, sourceOnly, unrelated];
const SEEDS = ["@openclinxr/api", "@openclinxr/data-mongodb", "@openclinxr/source-only"];

describe("hosted-api seed and target derivation", () => {
  it("derives workspace seeds from import specifiers, including subpaths, and ignores other imports", () => {
    // Assembled at runtime so this fixture is not itself an import of the -lib package.
    const libSpecifier = "@" + "session-state-lib/session-records";
    const seeds = workspaceSeedsFromSources([
      `import { db } from "@openclinxr/data-mongodb";\nimport { doc } from "@openclinxr/graphql/documents";\nconst m = await import("@cellix/server-mongodb-memory-mock");\nimport local from "./local.js";\nimport hono from "hono";\nimport { x } from "${libSpecifier}";`,
    ]);
    expect(seeds).toEqual([
      "@cellix/server-mongodb-memory-mock",
      "@openclinxr/api",
      "@openclinxr/data-mongodb",
      "@openclinxr/graphql",
      "@session-state-lib/session-records",
    ]);
  });

  it("build targets are the buildable dependency closure minus the API package itself", () => {
    expect(hostedApiBuildTargets(PACKAGES, SEEDS)).toEqual(["@openclinxr/data-mongodb", "@openclinxr/rest"]);
  });

  it("on the real graph the MongoDB boot import puts data-mongodb in the build targets", () => {
    const packages = workspacePackages();
    const seeds = bundleSeeds();
    expect(seeds).toContain("@openclinxr/data-mongodb");
    const targets = hostedApiBuildTargets(packages, seeds);
    expect(targets).toContain("@openclinxr/data-mongodb");
    expect(targets).not.toContain("@openclinxr/api");
    const byName = new Map(packages.map((pkg) => [pkg.name, pkg] as const));
    for (const target of targets) expect(byName.get(target)?.scripts, target).toContain("build");
  });

  it("relevance follows the graph: entries, dependencies and the boot file run; unrelated packages and docs do not", () => {
    expect(hostedApiRelevant(["apps/api/src/server.ts"], PACKAGES, SEEDS).relevant).toBe(true);
    expect(hostedApiRelevant(["apps/api/scripts/smoke-azure-node-bundle.ts"], PACKAGES, SEEDS).relevant).toBe(true);
    expect(hostedApiRelevant(["tools/openclinxr/api-mongo-boot.ts"], PACKAGES, SEEDS).relevant).toBe(true);
    expect(hostedApiRelevant(["packages/openclinxr/data-mongodb/src/x.ts"], PACKAGES, SEEDS).relevant).toBe(true);
    expect(hostedApiRelevant(["packages/openclinxr/rest/src/x.ts"], PACKAGES, SEEDS).relevant).toBe(true);
    expect(hostedApiRelevant(["packages/openclinxr/unrelated/src/x.ts"], PACKAGES, SEEDS).relevant).toBe(false);
    expect(hostedApiRelevant(["docs/progress.html"], PACKAGES, SEEDS).relevant).toBe(false);
  });

  it("the real bundle seeds include every package the smoke scripts import", () => {
    const packages = workspacePackages();
    const closure = dependenciesClosure(bundleSeeds(), packages);
    for (const name of ["@openclinxr/data-mongodb", "@openclinxr/graphql", "@openclinxr/xr-sync-client", "@cellix/server-mongodb-memory-mock"]) {
      expect(closure.has(name), name).toBe(true);
    }
  });
});
