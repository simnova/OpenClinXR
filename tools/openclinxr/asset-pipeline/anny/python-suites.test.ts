import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path, { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Runs the Anny pregnancy/age/BMI/breast python suite (generate_mesh_pregnancy_test pins
 * for the aisha-anny T0 waist-ring site + T1 cupsize solve, the aisha-anny-w1
 * hip counterweight, and the aisha-anny-body age-map and weight-solve/
 * absoluteCheck blocks) so pre-push gates it; before this nothing in the
 * repo invoked it.
 * Same mise spawn as the teeth-swap python suites: python comes from the
 * repo's mise config.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
// anny/ sits one level shallower than teeth-swap/, whose known-good root
// (makeclothes/fit-cli.ts:41) climbs four levels; climb four here.
const REPO_ROOT = path.resolve(HERE, "..", "..", "..", "..");

describe("anny generate_mesh python suite", () => {
  it("generate_mesh_pregnancy_test passes", () => {
    if (!existsSync(path.join(REPO_ROOT, "mise.toml"))) {
      throw new Error(`anny suites: derived repo root missing mise.toml: ${REPO_ROOT}`);
    }
    const proc = spawnSync(
      "mise",
      ["exec", "-C", REPO_ROOT, "--", "python3", "-m", "unittest", "discover", "-s", HERE, "-t", HERE, "-p", "generate_mesh_pregnancy_test.py"],
      { encoding: "utf8", timeout: 60_000 },
    );
    const tail = `${proc.stdout ?? ""}${proc.stderr ?? ""}`.slice(-3000);
    expect(proc.status, tail).toBe(0);
    expect(tail).toMatch(/Ran 9 tests/);
  });
});
