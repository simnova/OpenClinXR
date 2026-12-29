/**
 * Equipment runtime freeze record: subject-id grammar, freeze JSON paths,
 * runtime URL builders, and freeze read/write. Split from run.ts.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { repoRoot } from "@openclinxr/factory-station-core/runner";

/** Per-subject freeze record: declared equipment subject -> runtime asset URL contract. */
export const EQUIPMENT_RUNTIME_FREEZE_SCHEMA_VERSION = "openclinxr.equipment-runtime-freeze.v1" as const;

/** Tracked freeze-record root (relative to the repo root). */
export const EQUIPMENT_FREEZE_DIR_REL = "tools/openclinxr/asset-pipeline/trellis/equipment-freezes" as const;

/** Runtime public root (relative to repo root) whose `/xr-assets/...` subtree serves recorded runtime URLs. */
export const EQUIPMENT_PUBLIC_ROOT_REL = "apps/ui-xr/public" as const;

/** URL namespace prefix under which declared-equipment bake GLBs are served. */
export const EQUIPMENT_RUNTIME_ASSET_URL_PREFIX = "/xr-assets/medical-equipment/" as const;

/** Catalog-safe grammar for declared subject ids (safe for paths/URLs). */
export const EQUIPMENT_SUBJECT_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** True when subjectId matches the catalog-safe grammar (safe for paths/URLs). */
export function isCatalogSafeEquipmentSubjectId(subjectId: string): boolean {
  return EQUIPMENT_SUBJECT_ID_PATTERN.test(subjectId);
}

export function assertCatalogSafeEquipmentSubjectId(subjectId: string): void {
  if (!isCatalogSafeEquipmentSubjectId(subjectId)) {
    throw new Error(`equipment subject id ${JSON.stringify(subjectId)} is not catalog-safe`);
  }
}

function assertResolvedPathWithinRoot(candidate: string, root: string, what: string): void {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(candidate);
  if (resolved !== resolvedRoot && !resolved.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`${what} escapes public root ${resolvedRoot}: ${resolved}`);
  }
}

export type EquipmentRuntimeFreezeRecord = {
  schemaVersion: typeof EQUIPMENT_RUNTIME_FREEZE_SCHEMA_VERSION;
  subjectId: string;
  displayName: string;
  seed: number;
  remesh: boolean;
  decimationTarget: number;
  /** Bake output dir (absolute) that produced the frozen GLB. */
  bakeOutputDir: string;
  /** Export file name inside bakeOutputDir, e.g. `wall-clock.glb`. */
  glbExportName: string;
  /** sha256 hex of the frozen GLB at record time. */
  glbSha256: string;
  /** Runtime URL the declared subject resolves to under the tracked medical-equipment namespace. */
  runtimeAssetUrl: string;
  generatedAt: string;
  claimScope: string[];
  notEvidenceFor: string[];
};

/** Freeze-record root: OPENCLINXR_EQUIPMENT_FREEZE_DIR override, else the tracked tools dir. */
export function equipmentFreezeDir(root = repoRoot()): string {
  const env = process.env["OPENCLINXR_EQUIPMENT_FREEZE_DIR"];
  if (env && env.length > 0) return env;
  return path.join(root, EQUIPMENT_FREEZE_DIR_REL);
}

export function equipmentFreezeRecordPath(subjectId: string, root?: string): string {
  assertCatalogSafeEquipmentSubjectId(subjectId);
  return path.join(equipmentFreezeDir(root), `${subjectId}.freeze.json`);
}

/** Runtime public root: OPENCLINXR_EQUIPMENT_PUBLIC_ROOT override, else the tracked apps/ui-xr/public dir. */
export function equipmentPublicRoot(root = repoRoot()): string {
  const env = process.env["OPENCLINXR_EQUIPMENT_PUBLIC_ROOT"];
  if (env && env.length > 0) return env;
  return path.join(root, EQUIPMENT_PUBLIC_ROOT_REL);
}

/** Map a recorded /xr-assets/... runtime URL to the file serving it under a public root. */
export function equipmentRuntimeUrlToPublishedFile(runtimeAssetUrl: string, publicRoot: string): string {
  const publishedAbsPath = path.join(publicRoot, runtimeAssetUrl.replace(/^\/+/, ""));
  assertResolvedPathWithinRoot(publishedAbsPath, publicRoot, `runtime asset URL ${JSON.stringify(runtimeAssetUrl)}`);
  return publishedAbsPath;
}

/** Deterministic runtime URL for a declared subject's tracked promote target. */
export function runtimeAssetUrlForSubject(subjectId: string): string {
  assertCatalogSafeEquipmentSubjectId(subjectId);
  return `${EQUIPMENT_RUNTIME_ASSET_URL_PREFIX}${subjectId}.glb`;
}

/** Read the subject's freeze record. Missing/malformed/non-catalog -> null. */
export function readEquipmentRuntimeFreeze(
  subjectId: string,
  opts: { root?: string } = {},
): EquipmentRuntimeFreezeRecord | null {
  if (!isCatalogSafeEquipmentSubjectId(subjectId)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(equipmentFreezeRecordPath(subjectId, opts.root), "utf8")) as unknown;
  } catch {
    return null;
  }
  const rec = (typeof raw === "object" && raw !== null ? raw : null) as Partial<EquipmentRuntimeFreezeRecord> | null;
  if (!rec) return null;
  if (rec.schemaVersion !== EQUIPMENT_RUNTIME_FREEZE_SCHEMA_VERSION) return null;
  if (rec.subjectId !== subjectId) return null;
  if (typeof rec.displayName !== "string" || rec.displayName.length === 0) return null;
  if (typeof rec.bakeOutputDir !== "string" || rec.bakeOutputDir.length === 0) return null;
  if (typeof rec.glbExportName !== "string" || rec.glbExportName.length === 0) return null;
  if (typeof rec.glbSha256 !== "string" || !/^[0-9a-f]{64}$/u.test(rec.glbSha256)) return null;
  // Exact runtimeAssetUrlForSubject(subjectId) equality: a prefix-only match would admit traversal or another subject's URL.
  if (typeof rec.runtimeAssetUrl !== "string" || rec.runtimeAssetUrl !== runtimeAssetUrlForSubject(subjectId)) return null;
  if (typeof rec.generatedAt !== "string" || rec.generatedAt.length === 0) return null;
  return rec as EquipmentRuntimeFreezeRecord;
}

/** Write the subject's freeze record (called only after the GLB is published). */
export function writeEquipmentRuntimeFreeze(
  input: Omit<EquipmentRuntimeFreezeRecord, "schemaVersion" | "generatedAt">,
  opts: { root?: string } = {},
): EquipmentRuntimeFreezeRecord {
  assertCatalogSafeEquipmentSubjectId(input.subjectId);
  const record: EquipmentRuntimeFreezeRecord = {
    schemaVersion: EQUIPMENT_RUNTIME_FREEZE_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    ...input,
  };
  mkdirSync(equipmentFreezeDir(opts.root), { recursive: true });
  writeFileSync(equipmentFreezeRecordPath(record.subjectId, opts.root), `${JSON.stringify(record, null, 2)}\n`, "utf8");
  return record;
}
