import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { parseRoomPromoteArgs, promoteRoom } from "./room-promote-cli.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..", "..");
const SHIPPED_ROOM_GLB = join(REPO, "apps/ui-xr/public/xr-assets/environment/infinigen-ob-triage.glb");
const RIG_REL = "apps/ui-xr/public/xr-assets/lighting/ob_triage_room_v1.rig.json";
const GLB_REL = "apps/ui-xr/public/xr-assets/environment/infinigen-ob-triage.glb";

/**
 * G2-5d: a saved-case room build writes only to its run folder. With
 * --no-promote the tracked runtime rig/GLB keep their bytes; without it
 * the shipped-cast promote behaviour is unchanged.
 */
describe("room promote --no-promote (G2-5d)", () => {
  function fixture() {
    const root = mkdtempSync(join(tmpdir(), "rg-room-promote-"));
    const pubRoot = join(root, "repo");
    const outDir = join(root, "run-room");
    const rigTarget = join(pubRoot, RIG_REL);
    const glbTarget = join(pubRoot, GLB_REL);
    // Sentinels at the tracked runtime paths.
    mkdirSync(dirname(rigTarget), { recursive: true });
    mkdirSync(dirname(glbTarget), { recursive: true });
    writeFileSync(rigTarget, "sentinel-rig-bytes");
    copyFileSync(SHIPPED_ROOM_GLB, glbTarget);
    const chainGlb = join(root, "chain.glb");
    copyFileSync(SHIPPED_ROOM_GLB, chainGlb);
    const chainRig = join(root, "chain.rig.json");
    writeFileSync(chainRig, "chain-rig-bytes");
    const runChain = async (args: { outDir: string }) => {
      mkdirSync(args.outDir, { recursive: true });
      return {
        finalGlb: chainGlb,
        rigJson: chainRig,
        cache: "miss",
      };
    };
    return { root, pubRoot, outDir, rigTarget, glbTarget, runChain };
  }

  it("parses --no-promote and defaults it off", () => {
    expect(parseRoomPromoteArgs(["--environment", "ob_triage_room_v1", "--no-promote"]).noPromote).toBe(true);
    expect(parseRoomPromoteArgs(["--environment", "ob_triage_room_v1"]).noPromote).toBeFalsy();
  });

  it("with --no-promote the tracked runtime files keep their bytes", { timeout: 120000 }, async () => {
    const f = fixture();
    await promoteRoom(
      ["--environment", "ob_triage_room_v1", "--out-dir", f.outDir, "--no-promote"],
      { runChain: f.runChain as never, repositoryRoot: f.pubRoot, publicationTargetRoot: f.pubRoot },
    );
    expect(readFileSync(f.rigTarget, "utf8")).toBe("sentinel-rig-bytes");
    expect(readFileSync(f.glbTarget)).toEqual(readFileSync(SHIPPED_ROOM_GLB));
    expect(existsSync(join(f.outDir, "room-evidence-poses.json"))).toBe(true);
  });

  it("without --no-promote the shipped-cast promote still publishes", { timeout: 120000 }, async () => {
    const f = fixture();
    await promoteRoom(
      ["--environment", "ob_triage_room_v1", "--out-dir", f.outDir],
      { runChain: f.runChain as never, repositoryRoot: f.pubRoot, publicationTargetRoot: f.pubRoot },
    );
    expect(readFileSync(f.rigTarget, "utf8")).toBe("chain-rig-bytes");
    expect(readFileSync(f.glbTarget)).toEqual(readFileSync(SHIPPED_ROOM_GLB));
  });
});
