import { describe, expect, it } from "vitest";
import { referencedFolders, referencesOutsideDependencies, tsconfigReferences } from "./build-order.js";
import { type WorkspacePackage, workspacePackages } from "./lib.js";

const pkg = (name: string, dependencies: string[] = []): WorkspacePackage => ({ name, dir: `packages/${name}`, dependencies, scripts: ["build"] });

describe("project references follow package dependencies", () => {
  it("accepts a direct or an indirect dependency and names any other reference", () => {
    const packages = [pkg("leaf"), pkg("mid", ["leaf"]), pkg("top", ["mid"]), pkg("stray", ["leaf"])];
    const references: Record<string, string[]> = {
      "packages/top": ["packages/mid", "packages/leaf"],
      "packages/stray": ["packages/leaf", "packages/mid"],
    };
    expect(referencesOutsideDependencies(packages, (dir) => references[dir] ?? [])).toEqual([
      "packages/stray/tsconfig.json references mid, which stray does not depend on in package.json",
    ]);
  });

  it("reads references from a tsconfig with comments", () => {
    expect(referencedFolders("packages/a-lib/x", '{ // note\n "references": [{ "path": "../../b" },], }')).toEqual(["packages/b"]);
    expect(referencedFolders("packages/a", "{}")).toEqual([]);
  });

  it("holds for every package here", () => {
    const packages = workspacePackages();
    expect(packages.reduce((count, { dir }) => count + tsconfigReferences(dir).length, 0)).toBeGreaterThan(100);
    expect(referencesOutsideDependencies(packages, tsconfigReferences)).toEqual([]);
  });
});
