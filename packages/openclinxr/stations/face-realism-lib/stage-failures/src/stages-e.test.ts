import { describe, expect, it } from "vitest";
import { albedoEmbedBlockReason } from "@station-face-realism-lib/stage-failures";

describe("stage-8 albedo embed failure", () => {
  it("carries the script's last stderr/stdout line in blockReason", () => {
    const failure = Object.assign(new Error("Command failed: long truncated command"), {
      stdout: Buffer.from("preparing embed\n", "utf8"),
      stderr: Buffer.from(
        "trace detail\nnone of candidate skin materials ['mpfb_skin_wrong'] exists; materials found: ['mpfb_skin_actual']\n",
        "utf8",
      ),
    });

    expect(albedoEmbedBlockReason(failure)).toBe(
      "albedo embed failed: none of candidate skin materials ['mpfb_skin_wrong'] exists; materials found: ['mpfb_skin_actual']",
    );
  });
});
