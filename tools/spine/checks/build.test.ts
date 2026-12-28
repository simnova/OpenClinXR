import { describe, expect, it } from "vitest";
import {
  affectedPackagesForScript,
  dependenciesClosure,
  type WorkspacePackage,
  workspacePackages,
} from "../lib.js";
import { buildTargetsForAffectedRun } from "./build.js";

// Mirrors the PR #825 shape: an apps/api-only diff, plus the two repo-wide
// tests whose declared workspace dependencies were left unbuilt (`dist/`)
// by the affected build. Names, dirs and edges match the real manifests.
const api: WorkspacePackage = { name: "@openclinxr/api", dir: "apps/api", dependencies: [], scripts: ["build"] };
const xrSyncClient: WorkspacePackage = {
  name: "@openclinxr/xr-sync-client",
  dir: "packages/openclinxr/xr-sync-client",
  dependencies: [],
  scripts: ["build"],
};
const scenarioFixtures: WorkspacePackage = {
  name: "@openclinxr/scenario-fixtures",
  dir: "packages/openclinxr/scenario-fixtures",
  dependencies: [],
  scripts: ["build"],
};
const xrSyncServer: WorkspacePackage = {
  name: "@openclinxr/xr-sync-server",
  dir: "packages/openclinxr/xr-sync-server",
  dependencies: ["@openclinxr/scenario-fixtures", "@openclinxr/xr-sync-client"],
  scripts: ["build", "typecheck"],
};
const iwsdkSpike: WorkspacePackage = {
  name: "@openclinxr/iwsdk-spike",
  dir: "packages/openclinxr/arena/iwsdk-spike",
  dependencies: [],
  scripts: ["build"],
};
const uiXrIwsdkSpike: WorkspacePackage = {
  name: "@openclinxr/ui-xr-iwsdk-spike",
  dir: "apps/arena/ui-xr-iwsdk-spike",
  dependencies: ["@openclinxr/iwsdk-spike", "@openclinxr/scenario-fixtures", "@openclinxr/xr-sync-client", "@openclinxr/xr-sync-server"],
  scripts: ["build"],
};
const noBuildOwner: WorkspacePackage = {
  name: "@x/no-build-owner",
  dir: "packages/no-build-owner",
  dependencies: ["@openclinxr/xr-sync-client"],
  scripts: ["test"],
};
const sourceOnly: WorkspacePackage = { name: "@x/source-only", dir: "packages/source-only", dependencies: [], scripts: ["test"] };
const unrelated: WorkspacePackage = { name: "@x/unrelated", dir: "packages/unrelated", dependencies: [], scripts: ["build"] };
const PACKAGES: WorkspacePackage[] = [api, xrSyncClient, scenarioFixtures, xrSyncServer, iwsdkSpike, uiXrIwsdkSpike, noBuildOwner, sourceOnly, unrelated];

const REPO_WIDE_FILES = [
  "packages/openclinxr/xr-sync-server/src/xr-sync-server.test.ts",
  "apps/arena/ui-xr-iwsdk-spike/src/sync-probe/a-test-type-error-fails-the-test-typecheck.test.ts",
];

describe("buildTargetsForAffectedRun", () => {
  it("an apps/api-only change targets the repo-wide test owners, whose ^build deps cover the unbuilt dists", () => {
    const affected = affectedPackagesForScript(["apps/api/src/server.ts"], PACKAGES, "build");
    expect(affected.names).toEqual(["@openclinxr/api"]);

    const targets = buildTargetsForAffectedRun(affected.names, PACKAGES, REPO_WIDE_FILES);

    // The owners themselves are filters, so turbo's `^build` also builds
    // every workspace dependency they declare.
    expect(targets).toContain("@openclinxr/api");
    expect(targets).toContain("@openclinxr/xr-sync-server");
    expect(targets).toContain("@openclinxr/ui-xr-iwsdk-spike");
    const built = dependenciesClosure(targets, PACKAGES);
    for (const dep of ["@openclinxr/xr-sync-client", "@openclinxr/xr-sync-server", "@openclinxr/iwsdk-spike"]) {
      expect(built.has(dep), dep).toBe(true);
    }
  });

  it("includes an owner with no build script when a workspace dependency has one, and excludes one that cannot pull a build", () => {
    const targets = buildTargetsForAffectedRun([], PACKAGES, [
      "packages/no-build-owner/src/always-runs.test.ts",
      "packages/source-only/src/always-runs.test.ts",
      "tools/spine/checks/build.test.ts",
    ]);
    expect(targets).toEqual(["@x/no-build-owner"]);
  });

  it("dedupes and sorts, and returns nothing when neither the diff nor a repo-wide owner can pull a build", () => {
    const targets = buildTargetsForAffectedRun(["@openclinxr/xr-sync-server", "@openclinxr/xr-sync-server"], PACKAGES, REPO_WIDE_FILES);
    expect(targets).toEqual([...new Set(targets)].sort());
    expect(buildTargetsForAffectedRun([], PACKAGES, [])).toEqual([]);
    expect(buildTargetsForAffectedRun([], PACKAGES, ["packages/source-only/src/always-runs.test.ts"])).toEqual([]);
    expect(targets).not.toContain("@x/unrelated");
  });

  it("on the real workspace graph, an apps/api-only change pulls in the declared deps of the repo-wide owners", () => {
    const packages = workspacePackages();
    const affected = affectedPackagesForScript(["apps/api/src/server.ts"], packages, "build").names;
    expect(affected).toContain("@openclinxr/api");

    const targets = buildTargetsForAffectedRun(affected, packages, REPO_WIDE_FILES);

    expect(targets).toContain("@openclinxr/xr-sync-server");
    expect(targets).toContain("@openclinxr/ui-xr-iwsdk-spike");
    const built = dependenciesClosure(targets, packages);
    for (const dep of ["@openclinxr/xr-sync-client", "@openclinxr/xr-sync-server", "@openclinxr/iwsdk-spike"]) {
      expect(built.has(dep), dep).toBe(true);
    }
  });
});
