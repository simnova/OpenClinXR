/**
 * Publish-then-freeze for equipment bakes: hash-verified GLB publication
 * under the runtime public root, then the per-subject freeze record.
 * Split from run.ts; paths/URLs/records come from `@openclinxr/asset-registry/equipment-runtime-asset`.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import {
  assertCatalogSafeEquipmentSubjectId,
  EQUIPMENT_FREEZE_DIR_REL,
  EQUIPMENT_PUBLIC_ROOT_REL,
  equipmentFreezeRecordPath,
  equipmentPublicRoot,
  equipmentRuntimeUrlToPublishedFile,
  runtimeAssetUrlForSubject,
  writeEquipmentRuntimeFreeze,
  type EquipmentRuntimeFreezeRecord,
} from "@openclinxr/asset-registry/equipment-runtime-asset";

/** `opts.root` is a repo root; the registry builders take the freeze/public roots themselves. */
function freezeRootFromRepoRoot(root?: string): string | undefined {
  return root ? path.join(root, EQUIPMENT_FREEZE_DIR_REL) : undefined;
}

function publicRootFromRepoRoot(root?: string): string | undefined {
  return root ? path.join(root, EQUIPMENT_PUBLIC_ROOT_REL) : undefined;
}

export type EquipmentGlbPublication =
  | { ok: true; runtimeAssetUrl: string; publishedAbsPath: string; glbSha256: string }
  | {
      ok: false;
      reason: "source_glb_missing" | "source_sha_mismatch" | "publish_write_failed";
      detail?: string;
    };

/**
 * Atomically publish a hash-verified bake GLB under the runtime public root
 * (same-dir temp copy + rename, sha checked before and after). Failures clean
 * up and return { ok:false }; a non-catalog subject id throws before fs access.
 */
export function publishEquipmentRuntimeGlb(
  input: { subjectId: string; sourceGlbAbsPath: string; glbSha256: string; publicRoot?: string },
  opts: { root?: string } = {},
): EquipmentGlbPublication {
  assertCatalogSafeEquipmentSubjectId(input.subjectId);
  if (!existsSync(input.sourceGlbAbsPath)) {
    return { ok: false, reason: "source_glb_missing", detail: input.sourceGlbAbsPath };
  }
  const sourceSha = sha256File(input.sourceGlbAbsPath);
  if (!sourceSha || sourceSha !== input.glbSha256) {
    return {
      ok: false,
      reason: "source_sha_mismatch",
      detail: `recorded ${input.glbSha256} vs source ${sourceSha ?? "unreadable"}`,
    };
  }
  const runtimeAssetUrl = runtimeAssetUrlForSubject(input.subjectId);
  const publicRoot = input.publicRoot ?? equipmentPublicRoot(publicRootFromRepoRoot(opts.root));
  const targetAbs = equipmentRuntimeUrlToPublishedFile(runtimeAssetUrl, publicRoot);
  const tmpAbs = path.join(path.dirname(targetAbs), `.${path.basename(targetAbs)}.publish-${process.pid}.tmp`);
  try {
    mkdirSync(path.dirname(targetAbs), { recursive: true });
    copyFileSync(input.sourceGlbAbsPath, tmpAbs);
    renameSync(tmpAbs, targetAbs);
  } catch (error) {
    try {
      rmSync(tmpAbs, { force: true });
    } catch {
      // best-effort cleanup; the target itself was never written
    }
    return { ok: false, reason: "publish_write_failed", detail: error instanceof Error ? error.message : String(error) };
  }
  const publishedSha = sha256File(targetAbs);
  if (!publishedSha || publishedSha !== input.glbSha256) {
    try {
      rmSync(targetAbs, { force: true });
    } catch {
      // best-effort cleanup of a target that failed post-copy verification
    }
    return { ok: false, reason: "publish_write_failed", detail: "published target sha mismatch after copy" };
  }
  return { ok: true, runtimeAssetUrl, publishedAbsPath: targetAbs, glbSha256: input.glbSha256 };
}

export type EquipmentFreezePublication =
  | {
      ok: true;
      freezeRecord: EquipmentRuntimeFreezeRecord;
      runtimeAssetUrl: string;
      publishedAbsPath: string;
      freezeRecordPath: string;
    }
  | {
      ok: false;
      reason: "source_glb_missing" | "source_sha_mismatch" | "publish_write_failed";
      detail?: string;
      freezeRecordPath: string;
    };

/**
 * Publish-then-freeze after a mesh_exported bake: publish the hash-verified
 * GLB first, write the freeze JSON only after the publish succeeds.
 */
export function publishAndFreezeEquipmentBake(
  input: {
    subjectId: string;
    displayName: string;
    seed: number;
    remesh: boolean;
    decimationTarget: number;
    bakeOutputDir: string;
    glbExportName: string;
    publicRoot?: string;
    claimScope?: string[];
    notEvidenceFor?: string[];
  },
  opts: { root?: string } = {},
): EquipmentFreezePublication {
  assertCatalogSafeEquipmentSubjectId(input.subjectId);
  const glbAbs = path.join(input.bakeOutputDir, input.glbExportName);
  const glbSha256 = sha256File(glbAbs);
  const freezeRecordPath = equipmentFreezeRecordPath(input.subjectId, freezeRootFromRepoRoot(opts.root));
  if (!glbSha256) {
    return { ok: false, reason: "source_glb_missing", detail: glbAbs, freezeRecordPath };
  }
  const publication = publishEquipmentRuntimeGlb(
    {
      subjectId: input.subjectId,
      sourceGlbAbsPath: glbAbs,
      glbSha256,
      ...(input.publicRoot !== undefined ? { publicRoot: input.publicRoot } : {}),
    },
    opts,
  );
  if (!publication.ok) {
    return {
      ok: false,
      reason: publication.reason,
      freezeRecordPath,
      ...(publication.detail !== undefined ? { detail: publication.detail } : {}),
    };
  }
  const freezeRecord = writeEquipmentRuntimeFreeze(
    {
      subjectId: input.subjectId,
      displayName: input.displayName,
      seed: input.seed,
      remesh: input.remesh,
      decimationTarget: input.decimationTarget,
      bakeOutputDir: input.bakeOutputDir,
      glbExportName: input.glbExportName,
      glbSha256,
      runtimeAssetUrl: publication.runtimeAssetUrl,
      claimScope: input.claimScope ?? ["equipment_generate_station_publishes_hash_verified_glb_before_freeze"],
      notEvidenceFor: input.notEvidenceFor ?? [
        "quest_readiness",
        "clinical_accuracy_or_device_equivalence",
        "production_asset_readiness",
        "replacement_of_parametric_equipment_builders",
      ],
    },
    freezeRootFromRepoRoot(opts.root),
  );
  return {
    ok: true,
    freezeRecord,
    runtimeAssetUrl: publication.runtimeAssetUrl,
    publishedAbsPath: publication.publishedAbsPath,
    freezeRecordPath,
  };
}

function sha256File(absPath: string): string | null {
  try {
    if (!existsSync(absPath)) return null;
    return createHash("sha256").update(readFileSync(absPath)).digest("hex");
  } catch {
    return null;
  }
}
