import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifyFaceRealismInputs } from "@station-face-realism-lib/stage-shared";

const temporaryStores: string[] = [];

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function stagedStore(): string {
  const root = mkdtempSync(path.join(tmpdir(), "face-realism-inputs-"));
  temporaryStores.push(root);
  const members = new Map<string, Buffer>([
    ["uv-masks/mask-facecore.png", Buffer.from("mask")],
    ["face-fit/fit_weights_body2.json", Buffer.from('{"weights":[]}')],
  ]);
  const files = [...members].map(([relative, bytes]) => {
    const abs = path.join(root, relative);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, bytes);
    return {
      path: relative,
      sha256: sha256(bytes),
      bytes: bytes.length,
      source: `test:${relative}`,
    };
  });
  writeFileSync(path.join(root, "manifest.json"), `${JSON.stringify({ version: 1, files })}\n`);
  return root;
}

afterEach(() => {
  for (const store of temporaryStores.splice(0)) rmSync(store, { recursive: true, force: true });
});

describe("face-realism immutable input bundle", () => {
  it("accepts a complete staged directory without invoking Blender", () => {
    const root = stagedStore();
    expect(verifyFaceRealismInputs(root).files).toHaveLength(2);
  });

  it.each([
    "uv-masks/mask-facecore.png",
    "face-fit/fit_weights_body2.json",
  ])("fails closed and names a missing staged input: %s", (relative) => {
    const root = stagedStore();
    rmSync(path.join(root, relative));
    expect(() => verifyFaceRealismInputs(root)).toThrow(path.join(root, relative));
  });

  it("fails closed and names expected and actual hashes", () => {
    const root = stagedStore();
    const relative = "uv-masks/mask-facecore.png";
    writeFileSync(path.join(root, relative), "musk");
    expect(() => verifyFaceRealismInputs(root)).toThrow(/hash mismatch.*expected [a-f0-9]{64}, actual [a-f0-9]{64}/);
  });
});
