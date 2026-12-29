import { describe, expect, it } from "vitest";
import {
  APP_IMPORT_INVERSION_FREEZE,
  FACTORY_SCAN_ROOTS,
  detectFactoryAppImportInversions,
} from "@architecture-rules-lib/checks";

/**
 * RI11: in-memory-source counterweight tests moved from architecture-rules
 * `the-factory-does-not-import-the-apps-it-feeds.test.ts` into the owning
 * checks part. Same inputs and expected values; the live-tree assertions
 * stay in the archunit test.
 */
describe("factory-app import inversion (counterweights)", () => {
  it("(4) COUNTERWEIGHT: an unfrozen violation in a scanned root is reported", async () => {
    const found = detectFactoryAppImportInversions({
      freeze: APP_IMPORT_INVERSION_FREEZE,
      sources: [
        {
          file: "packages/openclinxr/factory-stations/src/planted-violation.ts",
          text: 'import { buildStationEnvironment } from "../../../../apps/ui-xr/src/station-environment.js";',
        },
      ],
    });
    expect(found).toHaveLength(1);
    expect(found[0]?.file).toBe("packages/openclinxr/factory-stations/src/planted-violation.ts");
  });

  it("(7) an app importing a DIFFERENT app is reported; its own files are not", () => {
    // Added 2026-09-06. apps/api/src/scenario-promotion-io.ts reached apps/ui-xr through a
    // specifier assembled from an array, so when the xr-scene extraction moved that module
    // neither tsgo nor knip saw the break and the api suite failed at runtime. The scan now
    // covers apps/api and apps/ui-admin, and an app's imports of its OWN files are ordinary.
    const cross = detectFactoryAppImportInversions({
      freeze: {},
      sources: [{ file: "apps/api/src/planted.ts", text: 'import { x } from "../../ui-xr/src/thing.js";' }],
    });
    expect(cross).toHaveLength(1);

    const intra = detectFactoryAppImportInversions({
      freeze: {},
      sources: [{ file: "apps/api/src/planted.ts", text: 'import { x } from "./sibling.js";' }],
    });
    expect(intra).toEqual([]);

    const scoped = detectFactoryAppImportInversions({
      freeze: {},
      sources: [{ file: "apps/api/src/planted.ts", text: 'import { x } from "@openclinxr/ui-xr";' }],
    });
    expect(scoped).toHaveLength(1);

    expect(FACTORY_SCAN_ROOTS).toContain("apps/api");
    expect(FACTORY_SCAN_ROOTS).toContain("apps/ui-admin");
  });

  it("(6) COUNTERWEIGHT: a scanned file with no app import is not reported", async () => {
    const found = detectFactoryAppImportInversions({
      freeze: {},
      sources: [
        {
          file: "packages/openclinxr/factory-stations/src/clean.ts",
          text: 'import { thing } from "./catalog.js";\nimport type { X } from "@openclinxr/shared-schemas";',
        },
      ],
    });
    expect(found).toEqual([]);
  });
});
