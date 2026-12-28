import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isRepoWideTest, repoWideTestFiles } from "./repo-wide-tests.js";

const SOMEWHERE = "packages/example/src/some-test.test.ts";

describe("repo-wide derivation: architecture package", () => {
  it("always includes architecture-rules tests, whatever they contain", () => {
    expect(
      isRepoWideTest(
        "packages/openclinxr-verification/architecture-rules/src/archunit-tests/anything.test.ts",
        "it('x', () => { expect(1).toBe(1); });",
      ),
    ).toBe(true);
    expect(
      isRepoWideTest("packages/openclinxr-verification/architecture-rules/src/checks/anything.test.ts", ""),
    ).toBe(true);
  });
});

describe("repo-wide derivation: disk reads of source and invariant files", () => {
  it("includes tests reading a source file as text in the readFileSync argument", () => {
    const sources = [
      `readFileSync(new URL("./main.ts", import.meta.url), "utf8")`,
      `readFileSync(SRC + "main.ts", "utf8")`,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: synthetic source text under test
      "readFileSync(`${SRC}main.ts`, \"utf8\")",
      `readFileSync(new URL("../../../packages/openclinxr/xr-dialogue/src/actor-turn-player.ts", import.meta.url), "utf8")`,
      `readFileSync(SRC + "main.ts", "utf8"); readFileSync(SRC + name, "utf8")`,
    ];
    for (const src of sources) {
      expect(isRepoWideTest(SOMEWHERE, src), src).toBe(true);
    }
  });

  it("includes tests reading a source file through a same-file const", () => {
    const src = [
      'const GENERATE_TS = path.join(HERE, "generate.ts");',
      'const SPEC_SOURCE = join(HERE, "../src/spec.ts");',
      "readFileSync(GENERATE_TS, \"utf8\");",
      "readFileSync(path.join(REPO, SPEC_SOURCE), \"utf8\");",
    ].join("\n");
    expect(isRepoWideTest(SOMEWHERE, src)).toBe(true);
  });

  it("includes tests reading invariant and config files", () => {
    const sources = [
      `readFileSync(path.join(HERE, "..", "public-api.json"), "utf8")`,
      `JSON.parse(readFileSync(join(dir, "export-ceiling.json"), "utf8"))`,
      `readFileSync("packages/openclinxr/factory-stations/consumes.json", "utf8")`,
      `readFileSync(new URL("../../../../thinning-policy.json", import.meta.url), "utf8")`,
      `readFileSync(join(REPO, "apps/ui-xr/package.json"), "utf8")`,
      `readFileSync(join(REPO, "tsconfig.base.json"), "utf8")`,
      `existsSync(join(REPO, "budgets/app.json"))`,
      // invariant name reached indirectly, e.g. through a helper parameter
      `const text = readFileSync(pinsPath, "utf8"); // pins come from export-ceiling.json`,
    ];
    for (const src of sources) {
      expect(isRepoWideTest(SOMEWHERE, src), src).toBe(true);
    }
  });

  it("includes source-tree walkers and TypeScript-checker scans", () => {
    const walk = [
      'const ROOTS = ["apps/ui-xr/src", "packages/openclinxr"];',
      "for (const dir of ROOTS) for (const e of readdirSync(dir, { withFileTypes: true })) {",
      '  if (e.name.endsWith(".ts")) readFileSync(join(dir, e.name), "utf8");',
      "}",
    ].join("\n");
    expect(isRepoWideTest(SOMEWHERE, walk)).toBe(true);
    expect(isRepoWideTest(SOMEWHERE, "ts.createProgram(files, options);")).toBe(true);
    expect(isRepoWideTest(SOMEWHERE, "createSourceFile(name, text);")).toBe(true);
    expect(isRepoWideTest(SOMEWHERE, 'readdirSync(join(REPO, "apps"))')).toBe(true);
  });
});

describe("repo-wide derivation: not repository-wide", () => {
  it("excludes fixture, temp-dir and binary-asset reads", () => {
    const sources = [
      `readFileSync(new URL("./__fixtures__/pose.json", import.meta.url), "utf8")`,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: synthetic source text under test
      'readFileSync(new URL("../../../../apps/ui-xr/public/generated-humanoids/${asset}", import.meta.url))',
      `readFileSync(join(tmp, "case.json"), "utf8")`,
      `readdirSync(GENERATED_DIR).filter((f) => /^mpfb-.*\\.glb$/.test(f))`,
      // a comment mentioning main.ts is not a read of main.ts
      `// bound at module load (main.ts, via resolveStartupRuntimeCast)\nreaddirSync(GENERATED_DIR)`,
      // import specifiers are traceable by --changed; no fs read at all
      `import { thing } from "./thing.ts";`,
      // the word budget as a variable is not a budget file
      `const budget = JSON.parse(readFileSync(fixturePath, "utf8"));`,
    ];
    for (const src of sources) {
      expect(isRepoWideTest(SOMEWHERE, src), src).toBe(false);
    }
  });
});

describe("repoWideTestFiles", () => {
  it("filters the included list through the derivation, preserving order, skipping unreadable files", () => {
    const included = [
      "packages/example/src/plain.test.ts",
      "apps/ui-xr/src/the-trace-counter-counts-synced-turns.test.ts",
      "packages/openclinxr-verification/architecture-rules/src/archunit-tests/the-apps-are-composition-roots.test.ts",
      "packages/example/src/unreadable.test.ts",
    ];
    const sources = new Map<string, string>([
      ["packages/example/src/plain.test.ts", "import { x } from './x.js'; it('x', () => {});"],
      [
        "apps/ui-xr/src/the-trace-counter-counts-synced-turns.test.ts",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: synthetic source text under test
        'readFileSync(`${SRC}main.ts`, "utf8")',
      ],
    ]);
    const readSource = (file: string) => {
      const src = sources.get(file);
      if (src === undefined) throw new Error(`ENOENT ${file}`);
      return src;
    };
    expect(repoWideTestFiles(included, readSource)).toEqual([
      "apps/ui-xr/src/the-trace-counter-counts-synced-turns.test.ts",
      "packages/openclinxr-verification/architecture-rules/src/archunit-tests/the-apps-are-composition-roots.test.ts",
    ]);
  });

  it("selects every file that caught PR #813, from their real sources on disk", () => {
    const caught = [
      "apps/ui-xr/src/the-replay-wiring-has-its-own-lines.test.ts",
      "apps/ui-xr/src/the-synced-flow-buttons-follow-the-server-phase.test.ts",
      "apps/ui-xr/src/the-synced-flow-panel-follows-the-server-phase.test.ts",
      "apps/ui-xr/src/the-trace-counter-counts-synced-turns.test.ts",
      "packages/openclinxr-verification/architecture-rules/src/archunit-tests/the-apps-are-composition-roots.test.ts",
      "packages/openclinxr-verification/architecture-rules/src/archunit-tests/package-export-surface-stays-within-its-ceiling.test.ts",
    ];
    for (const file of caught) {
      const source = readFileSync(join(process.cwd(), file), "utf8");
      expect(isRepoWideTest(file, source), file).toBe(true);
    }
  });
});
