import { describe, expect, it } from "vitest";
import {
  baselineDrift,
  findCrossPackageFsReadsInSource,
  isTestFilePath,
  parseBaselineRows,
  stronglyConnectedComponents,
  testReachesInsideOwnPackageInSource,
} from "@architecture-rules-lib/source-scan";

/**
 * RI11: synthetic source-text tests moved from architecture-rules
 * `public-interface-boundaries.test.ts` ("public-interface checker logic")
 * into the owning source-scan part, importing the published functions by
 * package name. Same inputs and expected values as before the move.
 */
describe("source-scan checker helpers (moved synthetic tests)", () => {
  it("diffs baselines exactly: new rows and stale rows are both reported", () => {
    expect(baselineDrift(["a | x", "b | y"], ["b | y", "c | z"])).toEqual({
      added: ["a | x"],
      stale: ["c | z"],
    });
    expect(baselineDrift(["a | x"], ["a | x"])).toEqual({ added: [], stale: [] });
    expect(parseBaselineRows("# comment\n\nb | y\na | x\nb | y\n")).toEqual(["a | x", "b | y"]);
  });

  it("finds cycles with stronglyConnectedComponents and leaves acyclic graphs alone", () => {
    expect(
      stronglyConnectedComponents(
        new Map([
          ["a", ["b"]],
          ["b", ["a"]],
          ["c", ["a"]],
        ]),
      ),
    ).toEqual([["a", "b"]]);
    expect(stronglyConnectedComponents(new Map([["x", ["x"]]]))).toEqual([["x"]]);
    expect(
      stronglyConnectedComponents(
        new Map([
          ["a", ["b"]],
          ["b", ["c"]],
        ]),
      ),
    ).toEqual([]);
  });

  it("classifies test paths in apps, packages and tools", () => {
    expect(isTestFilePath("packages/openclinxr/foo/src/foo.test.ts")).toBe(true);
    expect(isTestFilePath("packages/openclinxr/foo/src/__tests__/foo.ts")).toBe(true);
    expect(isTestFilePath("tools/openclinxr/tool.test.ts")).toBe(true);
    expect(isTestFilePath("tools/openclinxr/tool.ts")).toBe(false);
    expect(isTestFilePath("apps/ui-xr/src/main.ts")).toBe(false);
  });

  it("clause D: finds cross-package fs reads in a test but ignores own-package, temp, and ui-xr/public reads", () => {
    const dirs = [
      { dirRel: "apps/ui-xr", name: "@openclinxr/ui-xr" },
      { dirRel: "packages/openclinxr/foo", name: "@openclinxr/foo" },
      { dirRel: "packages/openclinxr/bar", name: "@openclinxr/bar" },
    ];
    const src = [
      `import { readFileSync, existsSync } from "node:fs";`,
      `import { join } from "node:path";`,
      `const own = readFileSync(join(__dirname, "./local-fixture.json"), "utf8");`,
      `const other = readFileSync(join(process.cwd(), "packages/openclinxr/bar/src/thing.ts"), "utf8");`,
      `const pub = existsSync("apps/ui-xr/public/xr-assets/room.glb");`,
      `const tmp = readFileSync("/tmp/scratch.txt", "utf8");`,
      `void own; void other; void pub; void tmp;`,
    ].join("\n");
    const hits = findCrossPackageFsReadsInSource(
      "packages/openclinxr/foo/src/foo.test.ts",
      src,
      "packages/openclinxr/foo",
      dirs,
    );
    expect(hits.map((h) => `${h.fsFunction}:${h.targetPath}:${h.targetPackage}`)).toEqual([
      "readFileSync:packages/openclinxr/bar/src/thing.ts:@openclinxr/bar",
    ]);
  });

  it("follows a path template, with one name or with a choice of names", () => {
    const targets = (text: string): string[] =>
      findCrossPackageFsReadsInSource("packages/openclinxr/foo/src/foo.test.ts", text, "packages/openclinxr/foo", [
        { dirRel: "packages/openclinxr/foo", name: "@openclinxr/foo" },
        { dirRel: "packages/openclinxr/bar", name: "@openclinxr/bar" },
        { dirRel: "packages/openclinxr/baz", name: "@openclinxr/baz" },
      ]).map((hit) => hit.targetPath);
    expect(targets('const dir = "packages/openclinxr/bar";\nreadFileSync(`${dir}/src/thing.ts`, "utf8");\n')).toEqual(["packages/openclinxr/bar/src/thing.ts"]);
    expect(
      targets('for (const dir of ["packages/openclinxr/baz", "packages/openclinxr/bar"]) readFileSync(`${dir}/src/thing.ts`, "utf8");\n').sort((a, b) => Number(a > b) - Number(a < b)),
    ).toEqual(["packages/openclinxr/bar/src/thing.ts", "packages/openclinxr/baz/src/thing.ts"]);
  });

  it("clause C1 helper: relative own-source imports count; package-name, test, test-support, fixture and asset imports do not", () => {
    const owner = "packages/openclinxr/foo";
    const file = "packages/openclinxr/foo/src/foo.test.ts";
    const reaches = (text: string) => testReachesInsideOwnPackageInSource(file, text, owner);
    expect(reaches(`import { helper } from "./helper.js";\n`)).toBe(true);
    expect(reaches(`import { helper } from "../helper.js";\n`)).toBe(true);
    expect(reaches(`import "./side-effect.js";\n`)).toBe(true);
    expect(reaches(`const loaded = import("./dyn.js");\nvoid loaded;\n`)).toBe(true);
    expect(reaches(`vi.mock("./helper.js", () => ({ helper: 1 }));\n`)).toBe(true);
    expect(reaches(`import { helper } from "@openclinxr/foo";\n`)).toBe(false);
    expect(reaches(`import { support } from "./foo.test-support.js";\n`)).toBe(false);
    expect(reaches(`import { fixture } from "./__fixtures__/data.js";\n`)).toBe(false);
    expect(reaches(`import { other } from "./other.test.js";\n`)).toBe(false);
    expect(reaches(`import { bar } from "../../bar/src/index.js";\n`)).toBe(false);
    expect(reaches(`import manifest from "../package.json" with { type: "json" };\nvoid manifest;\n`)).toBe(false);
    // Not a test file, or owner unknown: never a clause-C1 reach.
    expect(testReachesInsideOwnPackageInSource("packages/openclinxr/foo/src/helper.test-support.ts", `import { x } from './index.js';\n`, owner)).toBe(false);
    expect(testReachesInsideOwnPackageInSource(file, `import { helper } from "./helper.js";\n`, null)).toBe(false);
  });

});
