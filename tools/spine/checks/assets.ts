import { type AssetManifest, checkManifest, runCheck } from "../../openclinxr/asset-store/runtime-assets.js";
import { affectedContext, type Check, fail, logMode, REPO } from "../lib.js";

/** Operator 2026-12-16: bytes live in the asset store; the recipe and provenance that regenerate them stay in git. */
export const assetsCheck: Check = {
  name: "assets",
  risk: "A stored asset loses the recipe or provenance that regenerates it, or its bytes go back into git.",
  run: async () => {
    const ctx = affectedContext();
    logMode("assets", "full", `repository-wide check always runs full${ctx.base ? ` (affected base=${ctx.base} does not narrow it)` : ""}`);
    const problems = runCheck(REPO);
    if (problems.length > 0) fail(`${problems.length} asset-store manifest problems:\n${problems.join("\n")}`);
  },
  plant: async () => {
    // Planted break: the provenance sidecar was deleted from git while the bytes stayed in the store.
    const manifest: AssetManifest = {
      schemaVersion: 1,
      entries: [{ path: "a/b.dat", sha256: "0".repeat(64), bytes: 1, gitBlob: "0".repeat(40), provenance: "a/b.provenance.json", recipe: [] }],
    };
    const problems = checkManifest(manifest, new Set(), new Set(["a/b.dat"]), () => false);
    if (problems.length !== 1 || !problems[0]?.includes("provenance a/b.provenance.json is not tracked")) {
      fail(`deleted provenance was NOT caught: ${JSON.stringify(problems)}`);
    }
  },
};
