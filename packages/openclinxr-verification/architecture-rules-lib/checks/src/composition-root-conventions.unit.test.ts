import { describe, expect, it } from "vitest";
import {
  checkAppFileNaming,
  checkValidationSeparation,
  VALIDATION_SEPARATION_FREEZE,
} from "@architecture-rules-lib/checks";

/**
 * RI11: in-memory-source counterweight tests moved from architecture-rules
 * `the-apps-are-composition-roots.test.ts` into the owning checks part.
 * Same inputs and expected values; the live-tree assertions stay in the
 * archunit test.
 */
describe("composition-root conventions (counterweights)", () => {
  it("(7) COUNTERWEIGHT: a NEW file mixing a validator with other exports is reported", async () => {
    const found = checkValidationSeparation({
      freeze: VALIDATION_SEPARATION_FREEZE,
      sources: [
        {
          file: "apps/api/src/planted-mixed-module.ts",
          text: [
            "export function parseThing(raw: unknown) { return raw; }",
            "export function doTheWork() { return 1; }",
          ].join("\n"),
        },
      ],
    });
    expect(found).toHaveLength(1);
    expect(found[0]?.file).toBe("apps/api/src/planted-mixed-module.ts");
  });

  it("(8) COUNTERWEIGHT: a validator-only module is NOT reported", async () => {
    const found = checkValidationSeparation({
      freeze: {},
      sources: [
        {
          file: "apps/api/src/planted-validation.ts",
          text: [
            "export function parseThing(raw: unknown) { return raw; }",
            "export function validateOther(raw: unknown) { return raw; }",
          ].join("\n"),
        },
      ],
    });
    expect(found).toEqual([]);
  });

  it("(10) COUNTERWEIGHT: a PascalCase source in a covered root is reported", async () => {
    const found = checkAppFileNaming({
      sources: [{ file: "apps/ui-xr/src/PlantedPascalCase.ts", text: "export const x = 1;" }],
    });
    expect(found).toHaveLength(1);
  });

  it("(11) COUNTERWEIGHT: a test file keeps the name of the source it covers", async () => {
    const found = checkAppFileNaming({
      sources: [{ file: "apps/ui-xr/src/SomeThing.test.ts", text: "export const x = 1;" }],
    });
    expect(found).toEqual([]);
  });
});
