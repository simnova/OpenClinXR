/**
 * Mouth executor entry tests (MADR 0061 mouth executor).
 *
 * Fast clauses pin the problem/solution handshake; the slow clause proves the
 * moved seat reproduces the committed seating bytes (the receipt's
 * garmentProvenanceStamp.inputArchiveSha256, historical 5cab) through the new
 * entry, then replays the NORMAL garment stamp CLI on those bytes and proves
 * the output is the current stamped consumer file (receipt outputSha256,
 * 53d6). History is archived, not discarded: the 5cab oracle is asserted
 * against the receipt's own inputArchive field, never blind-reset, and the
 * 53d oracle is produced by the actual normal producer, never fabricated.
 * The stamp repacks the BIN (accessor reindex), so byte-identity is claimed
 * ONLY for the two CLI endpoints, not for intermediate layouts; geometry
 * equivalence (usage-mapped 102 base + 776 morph, all materials/images/
 * skins/anims/nodes/extensions, exactly 3 garment mesh.extras) is proven in
 * the worker lane (proofs/semantic-baseline.json + 3 tamper FAIL controls).
 * Optional mouthPhysicalCorrection post-stage (53d -> 2e256 via the normal
 * Main CLI seat-teeth-ff1-open08.ts): when the receipt carries it, its input
 * must equal the stamp output, the tool file hash must match, and the CLI is
 * re-run on the stamped temp bytes to prove the new output + top receipt
 * outputSha256. Old receipts without the stage still replay the stamp-only
 * path; a 2e256 top without the stage must not replay. Optional albedoRepair
 * post-stage (2e256 -> 86b0 via the normal producer bake-humanoid-albedo.ts
 * bakeGlbAlbedo): when the receipt carries it, its input must equal the
 * previous replay bytes, the producer + helper file hashes must match, and
 * the actual baker CLI is re-run on temp bytes to prove the new output +
 * top receipt outputSha256. The final top-equality checks run only after
 * every recorded post-stage, so old stamp-only/physical-only receipts keep
 * their strict final-top linkage and unrecorded extra finishes still fail.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Solution } from "@openclinxr/station-mouth-objective";
import { apply, buildProblem } from "@station-mouth-registry-lib/executor";

/**
 * A past revision's bytes, authenticated by sha256. The 2026-12-16 history shrink stripped large
 * blobs (git show then returns an earlier version); each was ingested into the asset store first.
 */
function historyBytes(repo: string, rev: string, relPath: string, sha: string): Buffer {
  const storeDir = process.env["OPENCLINXR_ASSET_STORE"]?.trim() || "/Volumes/files/openclinxr-assets/store";
  const stored = path.join(storeDir, "sha256", sha, path.posix.basename(relPath));
  if (existsSync(stored)) {
    const bytes = readFileSync(stored);
    if (sha256(bytes) === sha) return bytes;
  }
  return execFileSync("git", ["show", `${rev}:${relPath}`], { cwd: repo, maxBuffer: 1024 * 1024 * 512 });
}

/**
 * A file's bytes as a receipt pinned them, found by sha256 among the file's past revisions.
 * A receipt replays the code that produced it; a later edit (c5ee7b852 added the chest rebind,
 * ca92a4514 fixed the skin-shade buffer length) records its own byteLineage correction and must
 * not move the replayed stage.
 */
function pinnedBytes(repo: string, relPath: string, sha: string): Buffer {
  const current = readFileSync(path.join(repo, relPath));
  if (sha256(current) === sha) return current;
  const revisions = execFileSync("git", ["log", "--format=%H", "HEAD", "--", relPath], { cwd: repo, encoding: "utf8" })
    .split("\n")
    .filter((line) => line.length > 0);
  for (const revision of revisions) {
    const bytes = historyBytes(repo, revision, relPath, sha);
    if (sha256(bytes) === sha) return bytes;
  }
  throw new Error(`no revision of ${relPath} matches sha256 ${sha}`);
}

type LineageLevel = {
  outputSha256: string;
  outputBytes: number;
  byteLineage?: { preImageSha256?: string; recordedBefore: LineageLevel };
};

/**
 * Walks byteLineage down from the receipt top to the level whose output is `sha` (the replayed
 * stage chain), checking that every correction above it starts from the level below.
 */
function stageRecordedTop(top: LineageLevel, sha: string): LineageLevel {
  let level = top;
  while (level.outputSha256 !== sha && level.byteLineage) {
    const { preImageSha256, recordedBefore } = level.byteLineage;
    if (preImageSha256 !== undefined) expect(preImageSha256).toBe(recordedBefore.outputSha256);
    level = recordedBefore;
  }
  return level;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..", "..", "..", "..", "..");
const GLB_REL = "apps/ui-xr/public/generated-humanoids/mpfb-peds-parent-aisha.glb";
const RECEIPT_REL = `${GLB_REL.slice(0, -".glb".length)}.provenance.json`;

// Transitional direct-apply identity: the registry card replaces it with the
// pinned solver id/version. The verifier re-run catches unpinned output (d7).
const DIRECT_SOLVER_ID = "mouth-direct-apply";
const DIRECT_SOLVER_VERSION = "0.0.0";

// Immutable 5cab input archive: 40,345,712 B, sha256 5cab6676... (worker-lane
// proofs/inputs-evidence.txt). Asserted via the receipt's own inputArchive
// field below, never blind-reset.
const HISTORICAL_SEATING_BYTES = 40345712;

// Legitimate lineage rows (receipt garmentProvenanceStamp.changes, verified by
// the stamp worker against the actual cached .mhclo library + ledger).
const LEGITIMATE_ROWS: Array<[string, string]> = [
  ["female_tight_jeans", "punkduck_female_tight_jeans.mhclo"],
  ["footwear_toigo", "toigo_mj_cloth_shoes.mhclo"],
  ["toigo_t_shirt", "toigo_t_shirt.mhclo"],
];

// Exact known Main physical-correction tool path (normal Main CLI). Its hash
// is asserted via the receipt's own mouthPhysicalCorrection.toolSha256 below,
// never blind-reset.
const PHYS_TOOL = "tools/openclinxr/mouth-solver/seat-teeth-ff1-open08.ts";

// Exact known texture-grade tool path (ci-w11 D2 grade-tara-oversize-textures.py)
// + its committed graded-tightjeans input. Hashes asserted via the receipt's
// own textureGrade.toolSha256 / gradedTightjeansSha256 below, never blind-reset.
const GRADE_TOOL = "tools/openclinxr/evidence/humanoid-vetting/grade-tara-oversize-textures.py";

// Exact known chest-anchor tool path (ci-w11 D3 separate_chest_anchor_joints.mjs).
// Hash asserted via the receipt's own chestAnchorReseparation.toolSha256 below.
const CHEST_TOOL = "tools/openclinxr/asset-pipeline/anny/separate_chest_anchor_joints.mjs";

// Exact known orphan-prune tool + version + flags (ci-w11 D1 gltf-transform prune,
// same flags as #555). Version asserted via the receipt's own orphanPrune.toolVersion.
const PRUNE_FLAGS = ["--keep-attributes", "true", "--keep-indices", "true"] as const;

// Exact known hair restore tool (mesh-defects 2026-10-31). Hash asserted via the
// receipt's own hairPositionRestore.toolSha256 below.
const HAIR_TOOL = "tools/openclinxr/asset-pipeline/makeclothes/restore-mesh-positions.ts";
// st-weld2 D1 (ff4972a7b): post-export garment topology weld, replayed from the
// receipt's garmentTopologyWeld stage after the hair restore.
const WELD_TOOL = "tools/openclinxr/asset-pipeline/makeclothes/garment_topology_weld.py";
// st-palette R9: sRGB-correct weave fold (post-export byte stage, not a rebake),
// replayed from the receipt's garmentWeaveFold stage after the weld, the same
// way. Targets + renormalize/replace flags are recorded in the receipt; the
// tool is asserted by hash and re-run on the replay bytes.
const WEAVE_TOOL = "tools/openclinxr/asset-pipeline/makeclothes/attach-weave-base-color-textures.ts";
// bake-humanoid-albedo.ts bakeGlbAlbedo). Hashes are asserted via the
// receipt's own albedoRepair.producerSha256 / helperSha256 below, never
// blind-reset.
const ALBEDO_TOOL = "tools/openclinxr/asset-pipeline/trellis/bake-humanoid-albedo.ts";
const ALBEDO_HELPERS = [
  "tools/openclinxr/asset-pipeline/trellis/albedo-linear/colour-transfer.ts",
  "tools/openclinxr/asset-pipeline/trellis/albedo-linear/image-clone.ts",
] as const;

function sha256(bytes: Buffer | Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Receipt fields this replay needs; parsed from the committed receipt file. */
type ProducerReceipt = {
  outputSha256: string;
  outputBytes: number;
  preImageSha256: string;
  preImageBytes: number;
};

/** Parse the committed producer receipt (test-local copy of the deleted producer-preimage helper). */
function readProducerReceipt(repoRoot: string, receiptRel: string): ProducerReceipt {
  return JSON.parse(readFileSync(path.join(repoRoot, receiptRel), "utf8")) as ProducerReceipt;
}

/**
 * Temp path holding the pre-image bytes, located by sha256 in the asset
 * store or git history (test-local copy of the deleted producer-preimage
 * helper; the walk follows renames, depth 32).
 */
function loadProducerPreimage(
  repoRoot: string,
  glbRel: string,
  expectedSha256: string,
  expectedBytes: number,
  searchDepth = 32,
): string {
  const storeDir = process.env["OPENCLINXR_ASSET_STORE"]?.trim() || "/Volumes/files/openclinxr-assets/store";
  const stored = path.join(storeDir, "sha256", expectedSha256, path.posix.basename(glbRel));
  if (existsSync(stored)) {
    const bytes = readFileSync(stored);
    if (sha256(bytes) === expectedSha256) return writePreimage(bytes, expectedBytes);
  }
  const revisions = execFileSync("git", ["log", "--follow", "--format=%H", "HEAD", "--", glbRel], {
    cwd: repoRoot,
    encoding: "utf8",
  })
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, searchDepth);
  for (const revision of revisions) {
    let bytes: Buffer;
    try {
      bytes = execFileSync("git", ["show", `${revision}:${glbRel}`], {
        cwd: repoRoot,
        maxBuffer: 128 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      }) as Buffer;
    } catch {
      continue; // the revision that deleted the path (moved to the asset store)
    }
    if (sha256(bytes) === expectedSha256) return writePreimage(bytes, expectedBytes);
  }
  throw new Error(`no revision in the last ${searchDepth} matches preImageSha256 ${expectedSha256}`);
}

function writePreimage(bytes: Buffer, expectedBytes: number): string {
  if (bytes.length !== expectedBytes) {
    throw new Error(`pre-image byte count moved: ${bytes.length} vs receipt ${expectedBytes}`);
  }
  const dir = mkdtempSync(path.join(tmpdir(), "producer-preimage-"));
  const out = path.join(dir, "preimage.glb");
  writeFileSync(out, bytes);
  return out;
}

function directSolution(inputHash: string): Solution {
  return { solverId: DIRECT_SOLVER_ID, solverVersion: DIRECT_SOLVER_VERSION, inputHash, frames: [] };
}

describe("mouth executor", () => {
  it("buildProblem hashes the input bytes and pins the step3 clock", () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const problem = buildProblem(bytes, { targetGapMm: 3.743 });
    expect(problem.inputHash).toBe(sha256(bytes));
    expect(problem.trackId).toBe("step3-fixed-capture");
    expect(problem.frameRate).toBe(30);
    expect(problem.frameCount).toBe(124);
  });

  it("buildProblem refuses a non-positive target", () => {
    expect(() => buildProblem(new Uint8Array([1]), { targetGapMm: 0 })).toThrow();
    expect(() => buildProblem(new Uint8Array([1]), { targetGapMm: Number.NaN })).toThrow();
  });

  it("apply refuses a solution hash that does not match the input bytes", async () => {
    const bytes = new Uint8Array([9, 9, 9]);
    await expect(
      apply(bytes, directSolution("nope"), {
        targetGapMm: 3.743,
        solverId: DIRECT_SOLVER_ID,
        solverVersion: DIRECT_SOLVER_VERSION,
      }),
    ).rejects.toThrow(/inputHash/);
  });

  it("apply refuses provenance that does not name the solution solver", async () => {
    const bytes = new Uint8Array([9, 9, 9]);
    const problem = buildProblem(bytes, { targetGapMm: 3.743 });
    await expect(
      apply(bytes, directSolution(problem.inputHash), {
        targetGapMm: 3.743,
        solverId: "other",
        solverVersion: DIRECT_SOLVER_VERSION,
      }),
    ).rejects.toThrow(/provenance/);
  });

  it("apply through the new entry reproduces the seating bytes; normal stamp replay matches the consumer file", async () => {
    const pre = readProducerReceipt(REPO, RECEIPT_REL) as ReturnType<typeof readProducerReceipt> & {
      garmentProvenanceStamp: {
        tool: string;
        toolSha256: string;
        inputArchiveSha256: string;
        outputSha256: string;
        outputBytes: number;
        changes: string[];
      };
      mouthPhysicalCorrection?: {
        tool: string;
        toolSha256: string;
        inputSha256: string;
        inputBytes: number;
        outputSha256: string;
        outputBytes: number;
      };
      albedoRepair?: {
        tool: string;
        producerSha256: string;
        helperSha256: Record<string, string>;
        inputSha256: string;
        inputBytes: number;
        outputSha256: string;
        outputBytes: number;
        bakedBodyRow?: unknown;
      };
      textureGrade?: {
        tool: string;
        toolSha256: string;
        gradedTightjeans: string;
        gradedTightjeansSha256: string;
        gradedTightjeansBytes: number;
        inputSha256: string;
        inputBytes: number;
        outputSha256: string;
        outputBytes: number;
      };
      chestAnchorReseparation?: {
        tool: string;
        toolSha256: string;
        halfSpanM: number;
        inputSha256: string;
        inputBytes: number;
        outputSha256: string;
        outputBytes: number;
      };
      orphanPrune?: {
        tool: string;
        toolVersion: string;
        toolFlags: string;
        inputSha256: string;
        inputBytes: number;
        outputSha256: string;
        outputBytes: number;
      };
      hairPositionRestore?: {
        tool: string;
        toolSha256: string;
        mesh: string;
        sourceRevision: string;
        sourceSha256: string;
        inputSha256: string;
        inputBytes: number;
        outputSha256: string;
        outputBytes: number;
      };
      garmentTopologyWeld?: {
        tool: string;
        toolSha256: string;
        angleDeg: number;
        inputSha256: string;
        inputBytes: number;
        outputSha256: string;
        outputBytes: number;
      };
      garmentWeaveFold?: {
        tool: string;
        toolSha256: string;
        targets: string[];
        renormalize: boolean;
        replace: boolean;
        inputSha256: string;
        inputBytes: number;
        outputSha256: string;
        outputBytes: number;
      };
      lashFollowR8?: {
        tool: string;
        coreSha256: string;
        inputSha256: string;
      };
      skinShadeCarrier?: {
        tool: string;
        toolSha256: string;
        reference: string;
        inputSha256: string;
        inputBytes: number;
        outputSha256: string;
        outputBytes: number;
        producerSourceRevision?: string;
        producerSources?: string[];
      };
    };
    const stamp = pre.garmentProvenanceStamp;
    if (!stamp?.inputArchiveSha256 || !stamp?.outputSha256 || !stamp?.tool || !stamp?.toolSha256 || !Array.isArray(stamp?.changes)) {
      throw new Error("receipt missing garmentProvenanceStamp fields");
    }
    const prePath = loadProducerPreimage(REPO, GLB_REL, pre.preImageSha256, pre.preImageBytes);
    const preBytes = readFileSync(prePath);
    const problem = buildProblem(preBytes, { targetGapMm: 3.743 });
    expect(problem.inputHash).toBe(pre.preImageSha256);
    const { glbBytes, receiptNote } = await apply(
      preBytes,
      directSolution(problem.inputHash),
      { targetGapMm: 3.743, solverId: DIRECT_SOLVER_ID, solverVersion: DIRECT_SOLVER_VERSION },
    );
    // 1. Historical byte-exact oracle: seating reproduces the stamp input archive.
    expect(sha256(glbBytes)).toBe(stamp.inputArchiveSha256);
    expect(glbBytes.length).toBe(HISTORICAL_SEATING_BYTES);
    expect(receiptNote).toContain("mouth-executor apply");
    // 2. Actual normal-producer proof: recompute the stamp tool hash, pin lineage rows.
    expect(sha256(readFileSync(path.join(REPO, stamp.tool)))).toBe(stamp.toolSha256);
    expect(stamp.changes.length).toBe(LEGITIMATE_ROWS.length);
    for (const [frag, mhclo] of LEGITIMATE_ROWS) {
      expect(stamp.changes.some((c) => c.includes(frag) && c.includes(mhclo))).toBe(true);
    }
    // 3. Exact replay through the normal CLI on a temp copy; output is the stamp bytes.
    const dir = mkdtempSync(path.join(tmpdir(), "mouth-executor-replay-"));
    try {
      const tmpGlb = path.join(dir, "seat.glb");
      writeFileSync(tmpGlb, Buffer.from(glbBytes));
      execFileSync("pnpm", ["exec", "tsx", path.join(REPO, stamp.tool), tmpGlb], {
        cwd: REPO,
        stdio: "pipe",
        timeout: 300_000,
      });
      const stamped = readFileSync(tmpGlb);
      expect(sha256(stamped)).toBe(stamp.outputSha256);
      expect(stamped.length).toBe(stamp.outputBytes);
      // 3b. Optional mouthPhysicalCorrection post-stage (53d -> 2e256, normal Main CLI).
      const phys = pre.mouthPhysicalCorrection;
      if (phys) {
        if (!phys.tool || !phys.toolSha256 || !phys.inputSha256 || !phys.outputSha256 || !phys.inputBytes || !phys.outputBytes) {
          throw new Error("receipt mouthPhysicalCorrection missing fields");
        }
        expect(phys.inputSha256).toBe(stamp.outputSha256);
        expect(phys.inputBytes).toBe(stamp.outputBytes);
        expect(phys.tool).toBe(PHYS_TOOL);
        expect(sha256(readFileSync(path.join(REPO, phys.tool)))).toBe(phys.toolSha256);
        const physOut = path.join(dir, "phys.glb");
        execFileSync("pnpm", ["exec", "tsx", path.join(REPO, phys.tool), tmpGlb, physOut], {
          cwd: REPO,
          stdio: "pipe",
          timeout: 300_000,
        });
        const physBytes = readFileSync(physOut);
        expect(sha256(physBytes)).toBe(phys.outputSha256);
        expect(physBytes.length).toBe(phys.outputBytes);
      }
      // 3c. Track the current replay bytes; the final top linkage runs after all stages.
      let replayBytes = phys ? readFileSync(path.join(dir, "phys.glb")) : stamped;
      // 3d. Optional albedoRepair post-stage (2e256 -> 86b0, normal producer baker CLI).
      const albedo = pre.albedoRepair;
      if (albedo) {
        if (
          !albedo.tool || !albedo.producerSha256 || !albedo.helperSha256 ||
          !albedo.inputSha256 || !albedo.outputSha256 || !albedo.inputBytes || !albedo.outputBytes ||
          albedo.bakedBodyRow === undefined
        ) {
          throw new Error("receipt albedoRepair missing fields");
        }
        expect(albedo.tool).toBe(`${ALBEDO_TOOL}: bakeGlbAlbedo`);
        expect(Object.keys(albedo.helperSha256).sort()).toEqual([...ALBEDO_HELPERS].sort());
        expect(sha256(readFileSync(path.join(REPO, ALBEDO_TOOL)))).toBe(albedo.producerSha256);
        for (const helper of ALBEDO_HELPERS) {
          expect(sha256(readFileSync(path.join(REPO, helper)))).toBe(albedo.helperSha256[helper]);
        }
        expect(albedo.inputSha256).toBe(sha256(replayBytes));
        expect(albedo.inputBytes).toBe(replayBytes.length);
        const albedoIn = path.join(dir, path.basename(GLB_REL));
        writeFileSync(albedoIn, Buffer.from(replayBytes));
        const albedoOutDir = path.join(dir, "albedo");
        const reportPath = path.join(albedoOutDir, "report.json");
        execFileSync(
          "pnpm",
          ["exec", "tsx", path.join(REPO, ALBEDO_TOOL), "--inputs", albedoIn, "--outdir", albedoOutDir, "--report", reportPath],
          { cwd: REPO, stdio: "pipe", timeout: 300_000 },
        );
        const bakedBytes = readFileSync(path.join(albedoOutDir, path.basename(albedoIn)));
        expect(sha256(bakedBytes)).toBe(albedo.outputSha256);
        expect(bakedBytes.length).toBe(albedo.outputBytes);
        replayBytes = bakedBytes;
      }
      // 3e. Optional textureGrade post-stage (86b0 -> 2b2f, normal D2 grade CLI).
      const grade = pre.textureGrade;
      if (grade) {
        if (
          !grade.tool || !grade.toolSha256 || !grade.gradedTightjeans || !grade.gradedTightjeansSha256 ||
          !grade.inputSha256 || !grade.outputSha256 || !grade.inputBytes || !grade.outputBytes
        ) {
          throw new Error("receipt textureGrade missing fields");
        }
        expect(grade.tool).toBe(GRADE_TOOL);
        expect(sha256(readFileSync(path.join(REPO, GRADE_TOOL)))).toBe(grade.toolSha256);
        expect(sha256(readFileSync(path.join(REPO, grade.gradedTightjeans)))).toBe(grade.gradedTightjeansSha256);
        expect(grade.inputSha256).toBe(sha256(replayBytes));
        expect(grade.inputBytes).toBe(replayBytes.length);
        const gradeIn = path.join(dir, "grade-in.glb");
        const gradeOut = path.join(dir, "grade-out.glb");
        writeFileSync(gradeIn, Buffer.from(replayBytes));
        execFileSync(
          "mise",
          ["exec", "--", "python3", path.join(REPO, GRADE_TOOL), "--input", gradeIn, "--output", gradeOut, "--report", path.join(dir, "grade-report.json")],
          { cwd: REPO, stdio: "pipe", timeout: 300_000 },
        );
        const gradedBytes = readFileSync(gradeOut);
        expect(sha256(gradedBytes)).toBe(grade.outputSha256);
        expect(gradedBytes.length).toBe(grade.outputBytes);
        replayBytes = gradedBytes;
      }
      // 3f. Optional chestAnchorReseparation post-stage (2b2f -> c197, normal D3 CLI).
      const chest = pre.chestAnchorReseparation;
      if (chest) {
        if (
          !chest.tool || !chest.toolSha256 || !chest.halfSpanM ||
          !chest.inputSha256 || !chest.outputSha256 || !chest.inputBytes || !chest.outputBytes
        ) {
          throw new Error("receipt chestAnchorReseparation missing fields");
        }
        expect(chest.tool).toBe(CHEST_TOOL);
        // Replayed from the pinned bytes; resolved beside the root node_modules for its imports.
        const chestToolBytes = pinnedBytes(REPO, CHEST_TOOL, chest.toolSha256);
        expect(sha256(chestToolBytes)).toBe(chest.toolSha256);
        const chestToolDir = path.join(REPO, "node_modules", ".cache", "mouth-executor-pinned-tools");
        mkdirSync(chestToolDir, { recursive: true });
        const chestToolPath = path.join(chestToolDir, `${chest.toolSha256}.mjs`);
        writeFileSync(chestToolPath, chestToolBytes);
        expect(chest.inputSha256).toBe(sha256(replayBytes));
        expect(chest.inputBytes).toBe(replayBytes.length);
        const chestIn = path.join(dir, "chest-in.glb");
        const chestOut = path.join(dir, "chest-out.glb");
        writeFileSync(chestIn, Buffer.from(replayBytes));
        execFileSync(
          "node",
          [chestToolPath, "--input", chestIn, "--output", chestOut, "--report", path.join(dir, "chest-report.json"), "--half-span-m", String(chest.halfSpanM)],
          { cwd: REPO, stdio: "pipe", timeout: 300_000 },
        );
        const chestBytes = readFileSync(chestOut);
        expect(sha256(chestBytes)).toBe(chest.outputSha256);
        expect(chestBytes.length).toBe(chest.outputBytes);
        replayBytes = chestBytes;
      }
      // 3g. Optional orphanPrune post-stage (c197 -> ebbd, gltf-transform prune CLI).
      const prune = pre.orphanPrune;
      if (prune) {
        if (
          !prune.tool || !prune.toolVersion || !prune.inputSha256 ||
          !prune.outputSha256 || !prune.inputBytes || !prune.outputBytes
        ) {
          throw new Error("receipt orphanPrune missing fields");
        }
        expect(prune.tool).toBe("gltf-transform prune");
        const pruneVersion = execFileSync("pnpm", ["exec", "gltf-transform", "--version"], {
          cwd: REPO, encoding: "utf8",
        });
        expect(pruneVersion).toContain(prune.toolVersion);
        expect(prune.inputSha256).toBe(sha256(replayBytes));
        expect(prune.inputBytes).toBe(replayBytes.length);
        const pruneIn = path.join(dir, "prune-in.glb");
        const pruneOut = path.join(dir, "prune-out.glb");
        writeFileSync(pruneIn, Buffer.from(replayBytes));
        execFileSync(
          "pnpm",
          ["exec", "gltf-transform", "prune", pruneIn, pruneOut, ...PRUNE_FLAGS],
          { cwd: REPO, stdio: "pipe", timeout: 300_000 },
        );
        const prunedBytes = readFileSync(pruneOut);
        expect(sha256(prunedBytes)).toBe(prune.outputSha256);
        expect(prunedBytes.length).toBe(prune.outputBytes);
        replayBytes = prunedBytes;
      }
      // 3h. Optional hairPositionRestore post-stage (ebbd -> 57ea, restore-mesh-positions CLI).
      const hair = pre.hairPositionRestore;
      if (hair) {
        if (
          !hair.tool || !hair.toolSha256 || !hair.mesh || !hair.sourceRevision || !hair.sourceSha256 ||
          !hair.inputSha256 || !hair.outputSha256 || !hair.inputBytes || !hair.outputBytes
        ) {
          throw new Error("receipt hairPositionRestore missing fields");
        }
        expect(hair.tool).toBe(HAIR_TOOL);
        expect(sha256(readFileSync(path.join(REPO, HAIR_TOOL)))).toBe(hair.toolSha256);
        expect(hair.inputSha256).toBe(sha256(replayBytes));
        expect(hair.inputBytes).toBe(replayBytes.length);
        const [sourceRev, sourcePath] = hair.sourceRevision.split(/:(.*)/s) as [string, string];
        const source = historyBytes(REPO, sourceRev, sourcePath, hair.sourceSha256);
        expect(sha256(source)).toBe(hair.sourceSha256);
        const hairSrc = path.join(dir, "hair-source.glb");
        const hairGlb = path.join(dir, "hair.glb");
        writeFileSync(hairSrc, source);
        writeFileSync(hairGlb, Buffer.from(replayBytes));
        execFileSync(
          "pnpm",
          ["exec", "tsx", path.join(REPO, HAIR_TOOL), hairGlb, "--from", hairSrc, "--mesh", hair.mesh],
          { cwd: REPO, stdio: "pipe", timeout: 300_000 },
        );
        const hairBytes = readFileSync(hairGlb);
        expect(sha256(hairBytes)).toBe(hair.outputSha256);
        expect(hairBytes.length).toBe(hair.outputBytes);
        replayBytes = hairBytes;
      }
      const weld = pre.garmentTopologyWeld;
      if (weld) {
        if (
          !weld.tool || !weld.toolSha256 || !weld.angleDeg ||
          !weld.inputSha256 || !weld.outputSha256 || !weld.inputBytes || !weld.outputBytes
        ) {
          throw new Error("receipt garmentTopologyWeld missing fields");
        }
        expect(weld.tool).toBe(WELD_TOOL);
        expect(sha256(readFileSync(path.join(REPO, WELD_TOOL)))).toBe(weld.toolSha256);
        expect(weld.inputSha256).toBe(sha256(replayBytes));
        expect(weld.inputBytes).toBe(replayBytes.length);
        const weldGlb = path.join(dir, "weld.glb");
        writeFileSync(weldGlb, Buffer.from(replayBytes));
        execFileSync(
          "mise",
          ["exec", "--", "python3", path.join(REPO, WELD_TOOL), "--input", weldGlb, "--angle", String(weld.angleDeg)],
          { cwd: REPO, stdio: "pipe", timeout: 300_000 },
        );
        const weldBytes = readFileSync(weldGlb);
        expect(sha256(weldBytes)).toBe(weld.outputSha256);
        expect(weldBytes.length).toBe(weld.outputBytes);
        replayBytes = weldBytes;
      }
      // 3i. Optional garmentWeaveFold post-stage (st-palette R9: sRGB-correct
      // fold, post-export byte stage, not a rebake). Same replay contract as
      // the weld: assert the tool by hash, re-run it on the replay bytes with
      // the recorded targets, prove the recorded output + top receipt output.
      const weave = pre.garmentWeaveFold;
      if (weave) {
        if (
          !weave.tool || !weave.toolSha256 || !Array.isArray(weave.targets) ||
          weave.targets.length === 0 || typeof weave.renormalize !== "boolean" ||
          typeof weave.replace !== "boolean" ||
          !weave.inputSha256 || !weave.outputSha256 || !weave.inputBytes || !weave.outputBytes
        ) {
          throw new Error("receipt garmentWeaveFold missing fields");
        }
        expect(weave.tool).toBe(WEAVE_TOOL);
        expect(sha256(readFileSync(path.join(REPO, WEAVE_TOOL)))).toBe(weave.toolSha256);
        expect(weave.inputSha256).toBe(sha256(replayBytes));
        expect(weave.inputBytes).toBe(replayBytes.length);
        if (weave.renormalize && weave.replace) {
          throw new Error("receipt garmentWeaveFold asks for both renormalize and replace");
        }
        const weaveIn = path.join(dir, "weave-in.glb");
        const weaveReport = path.join(dir, "weave-report.json");
        writeFileSync(weaveIn, Buffer.from(replayBytes));
        const weaveArgs = ["exec", "tsx", path.join(REPO, WEAVE_TOOL), "--glb", weaveIn, "--report", weaveReport];
        for (const target of weave.targets) weaveArgs.push("--target", target);
        if (weave.renormalize) weaveArgs.push("--renormalize");
        if (weave.replace) weaveArgs.push("--replace");
        execFileSync("pnpm", weaveArgs, { cwd: REPO, stdio: "pipe", timeout: 300_000 });
        const wovenBytes = readFileSync(weaveIn);
        expect(sha256(wovenBytes)).toBe(weave.outputSha256);
        expect(wovenBytes.length).toBe(weave.outputBytes);
        replayBytes = wovenBytes;
      }
      // 3j. Optional skinShadeCarrier post-stage (st-vitbody3 r2/r4b): replay
      // the carrier producer after the weave instead of rewriting the weave's
      // own output pin to the later GLB digest.
      const carrier = pre.skinShadeCarrier;
      if (carrier) {
        if (
          !carrier.tool || !carrier.toolSha256 || !carrier.reference ||
          !carrier.inputSha256 || !carrier.outputSha256 ||
          !carrier.inputBytes || !carrier.outputBytes
        ) {
          throw new Error("receipt skinShadeCarrier missing fields");
        }
        // The tool resolves its producer source from its own path (parents[5]), so the pinned
        // tool and the producerSources at producerSourceRevision are laid out under one root.
        const carrierRoot = path.join(dir, "carrier-root");
        const toolBytes = pinnedBytes(REPO, carrier.tool, carrier.toolSha256);
        expect(sha256(toolBytes)).toBe(carrier.toolSha256);
        const rooted: [string, Buffer][] = [[carrier.tool, toolBytes]];
        const sourceRevision = carrier.producerSourceRevision;
        if (carrier.producerSources && !sourceRevision) throw new Error("receipt producerSources without producerSourceRevision");
        for (const rel of carrier.producerSources ?? []) {
          rooted.push([rel, execFileSync("git", ["show", `${sourceRevision}:${rel}`], { cwd: REPO, maxBuffer: 64 * 1024 * 1024 })]);
        }
        for (const [rel, bytes] of rooted) {
          mkdirSync(path.dirname(path.join(carrierRoot, rel)), { recursive: true });
          writeFileSync(path.join(carrierRoot, rel), bytes);
        }
        const carrierTool = carrier.producerSources ? path.join(carrierRoot, carrier.tool) : path.join(REPO, carrier.tool);
        expect(carrier.inputSha256).toBe(sha256(replayBytes));
        expect(carrier.inputBytes).toBe(replayBytes.length);
        const carrierGlb = path.join(dir, "skin-shade.glb");
        writeFileSync(carrierGlb, Buffer.from(replayBytes));
        execFileSync(
          "mise",
          ["exec", "--", "python3", carrierTool, carrierGlb, "--reference", carrier.reference],
          { cwd: REPO, stdio: "pipe", timeout: 300_000 },
        );
        const carrierBytes = readFileSync(carrierGlb);
        expect(sha256(carrierBytes)).toBe(carrier.outputSha256);
        expect(carrierBytes.length).toBe(carrier.outputBytes);
        replayBytes = carrierBytes;
      }
      // 3k. Optional lashFollowR8 post-stage (tsk_381fda384bdda8dc): replay the lash repack on
      // the carrier output; the stage records its input here and its output in the top fields.
      const lash = pre.lashFollowR8;
      if (lash) {
        if (!lash.tool || !lash.coreSha256 || !lash.inputSha256) {
          throw new Error("receipt lashFollowR8 missing fields");
        }
        const lashTool = path.join(REPO, lash.tool);
        expect(sha256(readFileSync(path.join(path.dirname(lashTool), "lash_follow_core.py")))).toBe(lash.coreSha256);
        expect(lash.inputSha256).toBe(sha256(replayBytes));
        const lashDir = path.join(dir, "lash");
        mkdirSync(lashDir);
        const lashGlb = path.join(lashDir, path.basename(GLB_REL));
        writeFileSync(lashGlb, Buffer.from(replayBytes));
        writeFileSync(lashGlb.replace(/\.glb$/, ".provenance.json"), '{\n "outputSha256": "0",\n "outputBytes": 0\n}\n');
        execFileSync(
          "mise",
          ["exec", "--", "python3", lashTool, "--directory", lashDir, "--actor", path.basename(GLB_REL)],
          { cwd: REPO, stdio: "pipe", timeout: 300_000 },
        );
        replayBytes = readFileSync(lashGlb);
      }
      // Final top linkage: the last recorded stage output is the receipt top, or the level a
      // byteLineage correction recorded before itself; each correction from there to the top
      // must name the bytes it started from (corrections are recorded, not replayed here).
      const stageTop = stageRecordedTop(pre as unknown as LineageLevel, sha256(replayBytes));
      expect(sha256(replayBytes)).toBe(stageTop.outputSha256);
      expect(replayBytes.length).toBe(stageTop.outputBytes);
      if (!albedo && stageTop.outputSha256 !== (phys ? phys.outputSha256 : stamp.outputSha256)) {
        throw new Error("receipt top outputSha256 does not match the last recorded stage and no albedoRepair stage is present");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // 4. Current consumer file matches the receipt.
    const currentBytes = readFileSync(path.join(REPO, GLB_REL));
    expect(sha256(currentBytes)).toBe(pre.outputSha256);
    expect(currentBytes.length).toBe(pre.outputBytes);
  }, 600_000);
});
