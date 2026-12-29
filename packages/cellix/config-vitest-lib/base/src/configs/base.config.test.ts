import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { baseConfig, createDefaultTypecheckConfig, defaultTestIncludePatterns } from "@config-vitest-lib/base";

// nativeCompilerPath is not published (no production consumer outside base.config.ts);
// the pinned checker is reached through createDefaultTypecheckConfig() and compared
// against the same resolution computed independently here.
const nativeCompilerPath = createRequire(import.meta.url).resolve("@cellix/config-typescript/compiler");

describe("base Vitest config", () => {
  it("uses pinned native compiler typechecking defaults", () => {
    expect(createDefaultTypecheckConfig()).toEqual({
      enabled: true,
      checker: nativeCompilerPath,
      tsconfig: "tsconfig.vitest.json",
      include: defaultTestIncludePatterns,
      exclude: ["**/node_modules/**", "src/archunit-tests/**", "**/dist/**", "**/coverage/**"],
      ignoreSourceErrors: true,
    });
  });

  it("uses lightweight v8 coverage defaults", () => {
    expect(baseConfig).toMatchObject({
      test: {
        coverage: {
          provider: "v8",
          reporter: ["text", "lcov"],
          reportsDirectory: "coverage",
        },
      },
    });
  });
});
