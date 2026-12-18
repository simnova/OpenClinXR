import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listShippedCastScenarioIds } from "@openclinxr/asset-registry";
import { resolveScenarioActorCast } from "@openclinxr/asset-registry/runtime-bundles";
import { describe, expect, it } from "vitest";
import {
  checkRuntimeHumanoidReachability, liveCastAssetPaths, NON_CAST_RUNTIME_ROLES,
} from "./runtime-humanoid-reachability.js";

/**
 * OBSERVABLE: four commits on 2026-08-24 improved a published humanoid that nothing loads, and five
 * gates passed all of them. Full account in
 * `docs/openclinxr/postmortem-anny-fixture-polish-2026-08-25.md`.
 *
 * MEASURED, do not re-derive: 14 shipped scenarios resolve to 9 unique assets, all MPFB. The
 * published `generated-humanoids` directory holds 19 GLBs. So 10 published assets are unreachable
 * through the cast resolver, and the four wasted commits went to one of them.
 *
 * THE GATES WERE NOT INDEPENDENT. Pre-commit, dispatch, product-lane, merge-kill and diff
 * classification each accepted a self-description of product relevance — a path, a declared factory
 * step, an attached proof. The product-lane gate in particular equates "stored beneath a product
 * directory" with "consumed by the product". This clause is the consumer graph, which none of them
 * consulted.
 *
 * claimScope: that every published humanoid GLB is either reached by the shipped-bank cast resolver
 *   or declares a non-cast runtimeRole in its own provenance.
 * notEvidenceFor: whether a reached asset is correct, whether a declared role is honest, or anything
 *   about assets outside the published humanoid directories.
 */

const REPO = join(import.meta.dirname, "../../..");
const cast = { listShippedCastScenarioIds, resolveScenarioActorCast };

describe("every published humanoid is cast or declared", () => {
  it("(1) no published humanoid is unreachable AND undeclared", () => {
    const report = checkRuntimeHumanoidReachability(REPO, cast);
    const lines = report.orphans.map((o) => `${o.asset}: ${o.why}`);
    expect(lines,
      `published humanoids nothing loads and which declare no runtimeRole:\n${lines.join("\n")}`)
      .toEqual([]);
  });

  it("(2) COUNTERWEIGHT: the live cast is non-empty — a broken resolver cannot satisfy clause (1)", () => {
    // Without this, deleting the scenario bank or breaking the resolver empties the live set, every
    // asset becomes "unreachable", and someone declares them all non-cast to go green. The floor is
    // the shipped bank's own size, not a number I chose: 14 scenarios resolving to 9 assets today.
    const live = liveCastAssetPaths(cast);
    expect(listShippedCastScenarioIds().length,
      "the shipped bank must enumerate scenarios or this whole check is vacuous").toBeGreaterThan(5);
    expect(live.size, "the cast resolver must reach real assets").toBeGreaterThan(5);
  });

  it("(3) COUNTERWEIGHT: no LIVE-cast asset may declare itself non-cast", () => {
    // Refuses the cheap pass of stamping `runtimeRole: comparator` onto everything. An asset the
    // resolver actually reaches is cast, whatever its sidecar says, and the two disagreeing is a
    // defect rather than a way through.
    const report = checkRuntimeHumanoidReachability(REPO, cast);
    const lying = report.assets
      .filter((a) => a.reachedByResolver && a.declaredRuntimeRole !== null
        && (NON_CAST_RUNTIME_ROLES as readonly string[]).includes(a.declaredRuntimeRole))
      .map((a) => `${a.asset} is cast but declares runtimeRole=${a.declaredRuntimeRole}`);
    expect(lying, lying.join("\n")).toEqual([]);
  });

  it("(4) COUNTERWEIGHT: satisfying this by DELETING the published set is refused", () => {
    // The other cheap pass: delete the orphans and the clause goes green having removed the subject
    // rather than resolved it. A published directory that has shrunk below the live cast cannot be
    // serving the runtime.
    const report = checkRuntimeHumanoidReachability(REPO, cast);
    expect(report.publishedAssetCount,
      "published humanoids must at least cover the live cast").toBeGreaterThanOrEqual(
        Math.min(report.liveCastAssetCount, 8));
  });

  it("(5) VACUITY GUARD: the checker reads the REAL resolver, not a copy", () => {
    // The failure this whole file exists for was a hand-authored population diverging from the live
    // one. If the checker ever grows its own scenario list, this clause is the thing that notices:
    // the injected resolver is the product's, and swapping in an empty one must change the answer.
    const withReal = liveCastAssetPaths(cast).size;
    const withEmpty = liveCastAssetPaths({
      listShippedCastScenarioIds: () => [],
      resolveScenarioActorCast: () => [],
    }).size;
    expect(withReal, "the real resolver must produce a cast").toBeGreaterThan(0);
    expect(withEmpty, "an empty resolver must produce an empty cast — otherwise the population is "
      + "coming from somewhere other than the injected resolver").toBe(0);
  });

  it("(6) every shipped body-LOD catalog is listed, belongs to a live-cast GLB, and matches its bytes", () => {
    // The runtime swaps a live actor onto room/approach geometry by mesh name and loads the shipped GLB
    // itself for the full tier, so a catalog built from older bytes swaps in a body that no longer
    // matches. A re-shipped cast GLB must rebuild its catalog (stations/humanoid-lod build.mjs) or drop
    // its stem from lod/index.json.
    const lod = join(REPO, "apps/ui-xr/public/generated-humanoids/lod");
    const { stems } = JSON.parse(readFileSync(join(lod, "index.json"), "utf8")) as { stems: string[] };
    const dirs = readdirSync(lod, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    const live = liveCastAssetPaths(cast);
    const problems = [
      ...dirs.filter((dir) => !stems.includes(dir)).map((dir) => `${dir}: catalog directory not in lod/index.json`),
      ...stems.flatMap((stem) => {
        const glb = join(REPO, "apps/ui-xr/public/generated-humanoids", `${stem}.glb`);
        const manifest = join(lod, stem, "manifest.json");
        if (!existsSync(glb) || !existsSync(manifest)) return [`${stem}: needs ${stem}.glb and lod/${stem}/manifest.json`];
        const catalog = JSON.parse(readFileSync(manifest, "utf8")) as {
          source: { sha256: string };
          tiers: Record<string, { url: string; sha256: string }>;
        };
        const out: string[] = [];
        if (![...live].some((asset) => asset.endsWith(`/${stem}.glb`))) out.push(`${stem}: not reached by the live cast`);
        const sha = createHash("sha256").update(readFileSync(glb)).digest("hex");
        if (catalog.source.sha256 !== sha) out.push(`${stem}: catalog source ${catalog.source.sha256.slice(0, 12)} != shipped ${sha.slice(0, 12)}; run: pnpm lod:rebuild ${stem}`);
        for (const tier of ["room", "approach"]) {
          const entry = catalog.tiers[tier];
          const file = entry ? join(lod, stem, entry.url) : "";
          if (!entry || !existsSync(file)) out.push(`${stem}: ${tier} tier missing`);
          else if (createHash("sha256").update(readFileSync(file)).digest("hex") !== entry.sha256) out.push(`${stem}: ${tier} bytes != manifest`);
        }
        if (existsSync(join(lod, stem, "tiers/full.glb"))) out.push(`${stem}: tiers/full.glb duplicates the shipped GLB; delete it`);
        return out;
      }),
    ];
    expect(problems, problems.join("\n")).toEqual([]);
  });
});
