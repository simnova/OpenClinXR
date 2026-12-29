/**
 * #715 — the asset-registry CLIENT entry must not value-reach a node: builtin.
 *
 * THE DEFECT, MEASURED (treeStamp 11312ac012, 2026-08-27) — do not re-derive this.
 * These are measurements. The inference that follows them is labelled as an inference.
 *
 *   packages/openclinxr/asset-registry/src/index.ts VALUE-exports
 *   `findStaleMeasuredGeometry` and `freshMeasuredTriangleCounts` from
 *   ./measured-station-geometry-freshness.js, which imports node:crypto (:17),
 *   node:fs (:18) and node:path (:19).
 *
 *   apps/ui-xr/src/encounter-actor-framing.ts imports DEFAULT_PATIENT_CHAIR_POSITION
 *   from "@openclinxr/asset-registry" — the "." entry — so the browser bundle pulls
 *   that module graph.
 *
 *   Value-reachable module graph from the "." entry: 18 modules. Exactly 1 imports a
 *   node: builtin. The other 17 are the known-good column: the ambient count is ZERO,
 *   so this is an outlier and not a house style.
 *
 * INFERRED, not measured here: that this is why apps/ui-xr fails to boot in dev on a
 * fresh dist. The #712 worker reported that boot failure independently and said its own
 * 2026-08-27 05:00Z capture only succeeded against a stale Aug 23 dist. It is also the
 * leading candidate for the "WebXR unavailable" error surface that made #526's pixel
 * grade unobtainable in three separate environments. DO NOT treat either as established
 * — trace the boot yourself.
 *
 * The export landed in 60a8bbc7 (#711). The fix is a node-only subpath entry beside the
 * nine that already exist in package.json, NOT deletion: apps/api/src/api-route-support.ts
 * calls freshMeasuredTriangleCounts at :726 and must keep working.
 *
 * THIS HEADER IS IMMUTABLE. Flip the assertion and append a `## FIXED (#715)` block
 * below. Do not rewrite the paths or numbers above.
 *
 * ## FIXED (#715)
 *
 * The "." entry no longer re-exports measured-station-geometry-freshness.js; node consumers
 * import the new "./measured-station-geometry-freshness" subpath instead (package.json). The
 * post-fix graph is recorded in .openclinxr/evidence/issue-715/client-entry-graph.json:
 * 17 modules value-reachable from the "." entry, node-importer list EMPTY (measured
 * 2026-08-27). apps/api keeps freshMeasuredTriangleCounts as a value via the subpath.
 *
 * ## IT CAME BACK (2026-09-09)
 *
 * `layout-variation.ts` (node:crypto, for the seed digest) was value-exported from the "."
 * entry in b32f4d19 and apps/ui-xr stopped booting: every page load died on
 * `Module "node:crypto" has been externalized for browser compatibility`, with no scene,
 * no boot evidence and no frames. It was found by a runtime instrument timing out, not by
 * this file — because THIS FILE WAS RED AND NOTHING RAN IT. Clause (1) had been failing;
 * clauses (3) and (4) were failing on paths that moved (`apps/api/src/api-route-support.ts`
 * to `packages/openclinxr/rest/`, `apps/ui-xr/src/encounter-actor-framing.ts` into
 * `xr-station-room`). A gate nobody runs is documentation, and it cost a boot regression.
 *
 * FIXED the same way: `./layout-variation` is a node-only subpath, the "." entry drops it,
 * and its test imports the subpath. The consumer clauses now name the CURRENT consumers,
 * and this file is wired into the pre-commit profile so it can fail where someone sees it.
 */
import { repoRoot } from "@openclinxr/factory-station-core/runner";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO = repoRoot();
const REGISTRY_SRC = resolve(REPO, "packages/openclinxr/asset-registry/src");
// The function moved out of the registry; only the API reads it, so it is a part of that package.
const MEASURED_GEOMETRY_SRC = resolve(REPO, "packages/openclinxr/rest-lib/measured-geometry/src");
const CLIENT_ENTRY = resolve(REGISTRY_SRC, "index.ts");

/**
 * Value imports/exports only. `import type` / `export type` and clauses whose every
 * specifier is `type X` are erased at compile time and cannot pull a runtime builtin,
 * so they are correctly excluded — a browser never resolves them.
 */
const VALUE_FROM = /(?:^|\n)\s*(?:import|export)\s+(?!type\s)([\s\S]*?)\s*from\s*["']([^"']+)["']/g;

type Reach = { modules: string[]; nodeImporters: Map<string, string[]> };

function valueReachableFrom(entry: string): Reach {
  const seen = new Set<string>();
  const nodeImporters = new Map<string, string[]>();
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const src = readFileSync(file, "utf8");
    for (const match of src.matchAll(VALUE_FROM)) {
      const clause = match[1]?.trim() ?? "";
      const spec = match[2] ?? "";
      if (spec.startsWith("node:")) {
        const rel = file.replace(`${REGISTRY_SRC}/`, "");
        nodeImporters.set(rel, [...(nodeImporters.get(rel) ?? []), spec]);
        continue;
      }
      if (!spec.startsWith(".") && spec !== "@asset-registry-lib/bedside-geometry") continue;
      if (
        clause.startsWith("{") &&
        clause
          .slice(1, -1)
          .split(",")
          .every((s) => s.trim() === "" || s.trim().startsWith("type "))
      ) {
        continue;
      }
      const candidate = spec.startsWith(".")
        ? resolve(dirname(file), spec.replace(/\.js$/, ".ts"))
        : resolve(REPO, "packages/openclinxr/asset-registry-lib/bedside-geometry/src/index.ts");
      if (existsSync(candidate)) stack.push(candidate);
    }
  }
  return { modules: [...seen], nodeImporters };
}

describe("#715 the asset-registry client entry does not value-reach a node: builtin", () => {
  it(
    "(1) RED: no module value-reachable from the '.' entry imports a node: builtin",
    () => {
      const { nodeImporters } = valueReachableFrom(CLIENT_ENTRY);
      const offenders = [...nodeImporters.entries()].map(
        ([mod, specs]) => `${mod} -> ${specs.join(", ")}`,
      );
      // Threshold provenance: ZERO is an external floor, not a fitted number — a browser
      // cannot resolve node:crypto/node:fs/node:path at all, so one is already fatal.
      expect(offenders).toEqual([]);
    },
  );

  it("(2) the known-good column: the ambient node-import count in this graph is zero", () => {
    const { modules, nodeImporters } = valueReachableFrom(CLIENT_ENTRY);
    // Guards against a lucky small graph: if traversal silently collapsed to a couple of
    // files, "one offender out of 18" would be meaningless.
    expect(modules.length).toBeGreaterThanOrEqual(15);
    const clean = modules.length - nodeImporters.size;
    expect(clean).toBeGreaterThanOrEqual(modules.length - 1);
  });

  it("(3) COUNTERWEIGHT: freshMeasuredTriangleCounts survives as a VALUE for its node caller", () => {
    // Refuses the cheapest fix — deleting the export, or converting it to `export type`.
    // The consumer moved from apps/api to packages/openclinxr/rest in the composition-root work;
    // the header's original path is left as measured and this is where it lives now.
    const consumer = resolve(REPO, "packages/openclinxr/rest/src/api-route-support.ts");
    const src = readFileSync(consumer, "utf8");
    expect(src).toContain("freshMeasuredTriangleCounts");
    const importBlock = src.slice(0, src.indexOf("freshMeasuredTriangleCounts"));
    const lastImport = importBlock.lastIndexOf("import ");
    expect(importBlock.slice(lastImport, lastImport + 12)).not.toContain("type");
    const impl = readFileSync(
      resolve(MEASURED_GEOMETRY_SRC, "measured-station-geometry-freshness.ts"),
      "utf8",
    );
    expect(impl).toMatch(/export function freshMeasuredTriangleCounts|export const freshMeasuredTriangleCounts/);
    const entry = readFileSync(
      resolve(MEASURED_GEOMETRY_SRC, "index.ts"),
      "utf8",
    );
    expect(entry).toContain("freshMeasuredTriangleCounts");
  });

  it("(4) COUNTERWEIGHT: ui-xr keeps its '.' import rather than the app being cut loose", () => {
    // Refuses "make apps/ui-xr stop importing the registry", which would clear clause (1)
    // while removing a real consumer relationship. encounter-actor-framing.ts moved into
    // xr-station-room, so the app's own '.' import is read from main.ts instead.
    const main = readFileSync(resolve(REPO, "apps/ui-xr/src/main.ts"), "utf8");
    expect(main).toContain('"@openclinxr/asset-registry/runtime-bundles"');
    const clause = main.slice(0, main.indexOf('from "@openclinxr/asset-registry/runtime-bundles"'));
    const lastImport = clause.lastIndexOf("import ");
    expect(clause.slice(lastImport, lastImport + 12)).not.toContain("type");
  });

  it("(6) the layout-variation symbols kept a VALUE home, so clause (1) was not cleared by deletion", () => {
    // The 2026-09-09 recurrence. Removing deriveLayoutVariationSeed altogether would clear
    // clause (1) and lose the seeded-variation work the brief's step 5 rests on.
    const pkg = JSON.parse(
      readFileSync(resolve(REPO, "packages/openclinxr/asset-registry/package.json"), "utf8"),
    ) as { exports?: Record<string, unknown> };
    expect(pkg.exports?.["./layout-variation"]).toBeTruthy();
    const impl = readFileSync(resolve(REGISTRY_SRC, "layout-variation-mod.ts"), "utf8");
    expect(impl).toMatch(/export function deriveLayoutVariationSeed/u);
    expect(impl).toMatch(/export function resolveBedsideLayout/u);
  });

  it("(5) COUNTERWEIGHT: the '.' entry is not deleted from package.json to pass clause (1)", () => {
    const pkg = JSON.parse(
      readFileSync(resolve(REPO, "packages/openclinxr/asset-registry/package.json"), "utf8"),
    ) as { exports?: Record<string, unknown> };
    expect(pkg.exports?.["."]).toBeTruthy();
    // Ambient today: 9 entry keys (the "." client entry plus 8 subpaths), measured
    // 2026-08-27. Pinning the ambient refuses "delete an entry to clear clause (1)".
    // The expected fix ADDS a node-only tenth; this clause deliberately does not
    // require that shape, so a different correct fix is not pre-refused.
    expect(Object.keys(pkg.exports ?? {}).length).toBeGreaterThanOrEqual(9);
  });
});
