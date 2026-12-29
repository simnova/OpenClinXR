import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FACE_REALISM_SHAPE_CLAUSES_STORE_ENV_VAR,
  resolveFaceRealismShapeClausesStore,
  verifyFaceRealismShapeClausesInputs,
} from "@station-face-realism-lib/stage-shared";

const temporaryStores: string[] = [];
const originalOverride = process.env[FACE_REALISM_SHAPE_CLAUSES_STORE_ENV_VAR];

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function stagedStore(): string {
  const root = mkdtempSync(path.join(tmpdir(), "face-shape-clauses-inputs-"));
  temporaryStores.push(root);
  const members = new Map<string, Buffer>([
    ["fixtures/tint-known-good.png", Buffer.from("tint-good")],
    ["fixtures/lid-known-bad.png", Buffer.from("lid-bad")],
  ]);
  const files = [...members].map(([relative, bytes]) => {
    const abs = path.join(root, relative);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, bytes);
    return {
      path: relative,
      sha256: sha256(bytes),
      bytes: bytes.length,
      source: `git test-sha:${relative}`,
    };
  });
  writeFileSync(path.join(root, "manifest.json"), `${JSON.stringify({ version: 1, files })}\n`);
  return root;
}

afterEach(() => {
  for (const store of temporaryStores.splice(0)) rmSync(store, { recursive: true, force: true });
  if (originalOverride === undefined) delete process.env[FACE_REALISM_SHAPE_CLAUSES_STORE_ENV_VAR];
  else process.env[FACE_REALISM_SHAPE_CLAUSES_STORE_ENV_VAR] = originalOverride;
});

describe("face-realism shape-clause immutable input bundle", () => {
  it("resolves an absolute dedicated override and verifies every member", () => {
    const root = stagedStore();
    process.env[FACE_REALISM_SHAPE_CLAUSES_STORE_ENV_VAR] = root;
    expect(resolveFaceRealismShapeClausesStore()).toBe(root);
    expect(verifyFaceRealismShapeClausesInputs()).toMatchObject({ version: 1 });
  });

  it("refuses a relative dedicated override", () => {
    process.env[FACE_REALISM_SHAPE_CLAUSES_STORE_ENV_VAR] = "relative/store";
    expect(() => resolveFaceRealismShapeClausesStore()).toThrow(/refusing non-absolute/);
  });

  it("fails closed and names a missing fixture", () => {
    const root = stagedStore();
    const relative = "fixtures/tint-known-good.png";
    rmSync(path.join(root, relative));
    expect(() => verifyFaceRealismShapeClausesInputs(root)).toThrow(path.join(root, relative));
  });

  it("fails closed and names a mismatched fixture", () => {
    const root = stagedStore();
    const relative = "fixtures/lid-known-bad.png";
    writeFileSync(path.join(root, relative), "bad-lid");
    expect(() => verifyFaceRealismShapeClausesInputs(root)).toThrow(
      new RegExp(`hash mismatch at ${path.join(root, relative)}: expected [a-f0-9]{64}, actual [a-f0-9]{64}`),
    );
  });
});
