import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const TSX_CLI = path.join(REPO_ROOT, "node_modules/tsx/dist/cli.mjs");

const HELP_ENTRIES = [
  "tools/openclinxr/asset-pipeline/environment/rooms-bake-cli.ts",
  "tools/openclinxr/asset-pipeline/environment/ward-finish-chain-cli.ts",
  "tools/openclinxr/asset-pipeline/environment/room-evidence-poses-cli.ts",
  "tools/openclinxr/asset-pipeline/environment/room-promote-cli.ts",
  "tools/openclinxr/asset-pipeline/equipment/finalize-equipment-glb-cli.ts",
  "tools/openclinxr/asset-pipeline/equipment/kenney-promote-cli.ts",
  "tools/openclinxr/asset-pipeline/humanoid-chain/run-chain.ts",
  "tools/openclinxr/asset-pipeline/trellis/iterate-optimize.ts",
  "tools/openclinxr/factory/generated-ed-station-runtime-bundle.ts",
] as const;

const REQUIRED_ARG_ENTRIES = HELP_ENTRIES.filter((entry) =>
  !entry.endsWith("rooms-bake-cli.ts")
  && !entry.endsWith("ward-finish-chain-cli.ts")
  && !entry.endsWith("generated-ed-station-runtime-bundle.ts"),
);

let scratch: string | null = null;

afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = null;
});

function invoke(entry: string, args: string[]) {
  return spawnSync(process.execPath, [TSX_CLI, path.join(REPO_ROOT, entry), ...args], {
    cwd: scratch ?? REPO_ROOT,
    encoding: "utf8",
    env: process.env,
  });
}

describe("asset pipeline CLI help contracts", () => {
  it("prints help with exit 0 before writing anything", { timeout: 30_000 }, () => {
    scratch = mkdtempSync(path.join(tmpdir(), "openclinxr-cli-help-"));
    for (const entry of HELP_ENTRIES) {
      for (const flag of ["--help", "-h"]) {
        const result = invoke(entry, [flag]);
        expect(result.status, `${entry} ${flag}: ${result.stderr}`).toBe(0);
        expect(result.stdout, `${entry} ${flag}`).toMatch(/usage:/iu);
        expect(readdirSync(scratch), `${entry} ${flag} wrote into cwd`).toEqual([]);
      }
    }
  });

  it("keeps missing required arguments non-zero", { timeout: 30_000 }, () => {
    scratch = mkdtempSync(path.join(tmpdir(), "openclinxr-cli-required-"));
    for (const entry of REQUIRED_ARG_ENTRIES) {
      const result = invoke(entry, []);
      expect(result.status, entry).not.toBe(0);
      expect(readdirSync(scratch), `${entry} wrote into cwd`).toEqual([]);
    }
  });

  it("wires the four documented root scripts", () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts).toMatchObject({
      "factory:case": "tsx tools/openclinxr/asset-pipeline/trellis/factory-case-cli.ts",
      "factory:rooms:bake": "tsx tools/openclinxr/asset-pipeline/environment/rooms-bake-cli.ts",
      "factory:trellis:hatch": "tsx tools/openclinxr/asset-pipeline/trellis/trellis-hatch-cli.ts",
      "asset:motion-bind": "tsx tools/openclinxr/asset-pipeline/makeclothes/motion-bind-cli.ts",
    });
  });
});
