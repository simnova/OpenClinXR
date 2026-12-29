import { createRequire } from "node:module";
import { nodeConfig } from "@cellix/config-vitest/node";
import { worktreeExcludePatterns } from "@cellix/config-vitest/worktree-excludes";
import { describe, expect, it } from "vitest";

// defaultTestIncludePatterns and nativeCompilerPath are not published by this package;
// both are asserted literally / by independent resolution against the published nodeConfig.
const defaultTestIncludePatterns = ["**/*.{test,spec}.?(c|m)[jt]s?(x)", "tests/**/*.{test,spec}.?(c|m)[jt]s?(x)"];
const nativeCompilerPath = createRequire(import.meta.url).resolve("@cellix/config-typescript/compiler");

describe("node Vitest config", () => {
  it("merges base coverage with Node-oriented test defaults", () => {
    expect(nodeConfig["test"]?.exclude).toEqual(
      expect.arrayContaining([...worktreeExcludePatterns, "src/archunit-tests/**"]),
    );
    expect(nodeConfig).toMatchObject({
      test: {
        environment: "node",
        include: defaultTestIncludePatterns,
        testTimeout: 5000,
        typecheck: {
          enabled: false,
          checker: nativeCompilerPath,
          tsconfig: "tsconfig.vitest.json",
        },
        coverage: {
          provider: "v8",
          excludeAfterRemap: true,
        },
      },
    });
  });
});
