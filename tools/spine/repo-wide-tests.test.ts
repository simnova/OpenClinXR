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
      `readFileSync(new URL("../../../packages/openclinxr/xr-dialogue-lib/actor-turn-playback/src/actor-turn-player.ts", import.meta.url), "utf8")`,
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

describe("repo-wide derivation: helpers, loop variables and own-dir walks", () => {
  it("includes tests reading through a one-level local helper called with a source path", () => {
    const sources = [
      // URL const handed to a `read(file)` helper (scheduler shape)
      [
        'const RUNTIME_TYPES = new URL("../runtime-types.ts", import.meta.url);',
        'function read(file: URL): string { return readFileSync(file, "utf8"); }',
        "const types = read(RUNTIME_TYPES);",
      ].join("\n"),
      // snippet helper whose file parameter is the second argument (lip-sync shape)
      [
        "function expectSnippetInFile(label: string, file: string, snippet: string): void {",
        '  expect(readFileSync(file, "utf8")).toContain(snippet);',
        "}",
        'const measure = path.join(ARENA, "measure.ts");',
        'expectSnippetInFile("x", measure, "y");',
      ].join("\n"),
      // helper param fed by a `.ts` const built with join (motion-compiler shape)
      [
        "function declaredUnionMembers(sourcePath: string, bindingName: string): string[] {",
        '  return readFileSync(sourcePath, "utf8").split(bindingName);',
        "}",
        'const schemas = join(REPO_ROOT, "packages/openclinxr/shared-schemas/src/schemas.ts");',
        'declaredUnionMembers(schemas, "ComplianceRegionSchema");',
      ].join("\n"),
      // arrow helper defined inside the test, called with a `.test.ts` path const (agent-loop shape)
      [
        'const count = (p: string) => readFileSync(join(ROOT, p), "utf8").length;',
        'const UNFLIPPED = "packages/openclinxr/stations/cast-fleet-evidence/src/x.test.ts";',
        "expect(count(UNFLIPPED)).toBeGreaterThan(0);",
      ].join("\n"),
      // path threaded through a local const inside the helper before the read
      [
        "function readJoined(dir: string, name: string): string {",
        "  const full = join(dir, name);",
        '  return readFileSync(full, "utf8");',
        "}",
        'readJoined(HERE, "main.ts");',
      ].join("\n"),
    ];
    for (const src of sources) {
      expect(isRepoWideTest(SOMEWHERE, src), src).toBe(true);
    }
  });

  it("includes own-directory and `.test.ts` walkers, and loop variables over `.ts` collections", () => {
    const sources = [
      // no apps/packages literal: walk of the test's own dir, read back via loop variable
      [
        "for (const entry of await readdir(HERE, { withFileTypes: true })) {",
        '  if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) files.push(join(HERE, entry.name));',
        "}",
        "for (const file of files) await readFile(file, \"utf8\");",
      ].join("\n"),
      // filter on `.test.ts` sources read in the same chain
      'readdirSync(API_SRC).filter((name) => name.endsWith(".test.ts")).map((name) => readFileSync(join(API_SRC, name), "utf8"));',
      // loop variable over a const collection of `.ts` paths
      [
        'const SOURCES = ["src/a.ts", "src/b.ts"];',
        'for (const f of SOURCES) readFileSync(f, "utf8");',
      ].join("\n"),
    ];
    for (const src of sources) {
      expect(isRepoWideTest(SOMEWHERE, src), src).toBe(true);
    }
  });

  it("excludes helpers and walkers that only touch fixtures, temp files and generic JSON", () => {
    const sources = [
      // helper read, but only ever called with fixture paths
      [
        "function read(p: string): string { return readFileSync(p, \"utf8\"); }",
        'const GLB_PATH = join(HERE, "rig.glb");',
        'read(join(tmp, "pose.json")); read(GLB_PATH);',
      ].join("\n"),
      // `.ts` name appears only in a temp-tree write; the read is of the write's result
      [
        'writeFileSync(path.join(tree, "tracked.ts"), "x\\n");',
        'const written = readFileSync(result.path, "utf8");',
      ].join("\n"),
      // generic generated-JSON export read through a const (data, not source/config)
      [
        'const EXPORT_PATH = "packages/openclinxr/scenario-fixtures/generated/actor-phenotype.v1.json";',
        'readFileSync(join(REPO_ROOT, EXPORT_PATH), "utf8");',
      ].join("\n"),
      // directory walk filtering JSON only
      'for (const f of readdirSync(dir)) { if (!f.endsWith(".json")) continue; readFileSync(join(dir, f), "utf8"); }',
      // a `readFileSync(...)` spelling inside a string payload is not a read
      "const payload = 'import fs from \"node:fs\"; fs.readFileSync(\"/etc/passwd\")';",
    ];
    for (const src of sources) {
      expect(isRepoWideTest(SOMEWHERE, src), src).toBe(false);
    }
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

  it("selects the genuine source-text readers found in review, from their real sources on disk", () => {
    const genuine = [
      "apps/api/src/the-azure-bundle-must-not-pull-tinyglobby.test.ts",
      "apps/api/src/the-world-compile-route-is-hit-in-a-test.test.ts",
      "packages/openclinxr/agent-loop/src/a-live-rule-refuses-an-unflipped-plant.test.ts",
      "packages/openclinxr/scenario-runtime/src/branch-scheduler/the-scheduler-is-reachable-from-the-composition-root.test.ts",
      "packages/openclinxr/stations/render-parity/src/capture-subject.test.ts",
      "packages/openclinxr/stations/render-parity/src/deps-boundary.test.ts",
      "packages/openclinxr/xr-dialogue-lib/live-stt/src/s2-port-provenance.test.ts",
      "packages/openclinxr/xr-dialogue-lib/actor-turn-playback/src/player-baked-intake.source-contract.test.ts",
    ];
    for (const file of genuine) {
      const source = readFileSync(join(process.cwd(), file), "utf8");
      expect(isRepoWideTest(file, source), file).toBe(true);
    }
  });

  it("leaves the reviewer's remaining missed files out: fixtures, temp reads, generic JSON, asset hashes and string payloads", () => {
    const excluded = [
      // reads one pre-fix artifact JSON via an imported path const; heavy integration test
      "apps/api/src/scenario-promotion-path.test.ts",
      // `.graphql` reads only: a non-TS change under packages/ already forces a full run
      "packages/openclinxr/graphql/src/admin-graphql.test.ts",
      // hashes shipped GLB bytes against provenance sidecars (heavy asset reader)
      "apps/ui-xr/src/the-shipped-humanoids-hash-to-their-provenance.test.ts",
      // reads back a temp-tree baseline it wrote itself
      "packages/openclinxr/agent-loop/src/done-when-rules.test.ts",
      // reads committed source-record JSON files (generic data, not source/config)
      "packages/openclinxr/arena/iwsdk-spike/src/iwsdk-spike-plan.test.ts",
      // readFileSync calls are over its own mkdtemp store; the `.ts` const is a tsx subprocess arg
      "packages/openclinxr/factory-station-core/src/post-export-stage-mint.test.ts",
      // generated phenotype JSON export read via a const
      "packages/openclinxr/stations/cast-fleet-evidence/src/cast-fleet/every-cast-actor-has-a-phenotype.test.ts",
      // the only `readFileSync(` is a string payload fed to the code under test
      "packages/openclinxr/motion-compiler/src/the-planner-schema-admits-no-unknown-payload.test.ts",
      // motion contact-phases JSON read via a local path const
      "packages/openclinxr/xr-humanoid-animation-lib/foot-base/src/foot-base-stride-retarget-mod.test.ts",
    ];
    for (const file of excluded) {
      const source = readFileSync(join(process.cwd(), file), "utf8");
      expect(isRepoWideTest(file, source), file).toBe(false);
    }
  });
});
