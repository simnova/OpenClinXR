/**
 * Validator for physics-touch run files (see run-file.ts for the format).
 * Kept in its own module so the app's validator stays separate from the
 * run-file builder and checksum comparison.
 */

import type {
  PhysicsTickInput,
  SnapshotChecksum,
} from "@openclinxr/physics-touch-contract";
import {
  PHYSICS_TOUCH_RUN_SCHEMA_VERSION,
  type PhysicsTouchRunFile,
} from "./run-file.js";

export type ParsePhysicsTouchRunFileResult =
  | { ok: true; run: PhysicsTouchRunFile }
  | { ok: false; error: string };

const SHA256_HEX = /^[a-f0-9]{64}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function parseTickInput(value: unknown, index: number): PhysicsTickInput | string {
  if (!isRecord(value)) return `inputLog.entries[${index}] must be an object`;
  if (!Number.isInteger(value["tick"])) return `inputLog.entries[${index}].tick must be an integer`;
  if (!isNonEmptyString(value["handedness"])) return `inputLog.entries[${index}].handedness must be a string`;
  if (!Array.isArray(value["jointPoses"])) return `inputLog.entries[${index}].jointPoses must be an array`;
  for (const [poseIndex, pose] of (value["jointPoses"] as unknown[]).entries()) {
    if (!isRecord(pose)) return `inputLog.entries[${index}].jointPoses[${poseIndex}] must be an object`;
    if (!isNonEmptyString(pose["jointId"])) return `inputLog.entries[${index}].jointPoses[${poseIndex}].jointId must be a string`;
    const position = pose["position"];
    const rotation = pose["rotation"];
    if (!isRecord(position) || !isFiniteNumber(position["x"]) || !isFiniteNumber(position["y"]) || !isFiniteNumber(position["z"])) {
      return `inputLog.entries[${index}].jointPoses[${poseIndex}].position must have numeric x/y/z`;
    }
    if (!isRecord(rotation) || !isFiniteNumber(rotation["x"]) || !isFiniteNumber(rotation["y"]) || !isFiniteNumber(rotation["z"]) || !isFiniteNumber(rotation["w"])) {
      return `inputLog.entries[${index}].jointPoses[${poseIndex}].rotation must have numeric x/y/z/w`;
    }
  }
  if (!isFiniteNumber(value["pinchStrength"])) return `inputLog.entries[${index}].pinchStrength must be a number`;
  const contactRegionId = value["contactRegionId"];
  if (contactRegionId !== null && typeof contactRegionId !== "string") {
    return `inputLog.entries[${index}].contactRegionId must be a string or null`;
  }
  return value as unknown as PhysicsTickInput;
}

export function parsePhysicsTouchRunFile(text: string): ParsePhysicsTouchRunFileResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "file is not valid JSON" };
  }
  if (!isRecord(raw)) return { ok: false, error: "run file must be a JSON object" };
  if (raw["schemaVersion"] !== PHYSICS_TOUCH_RUN_SCHEMA_VERSION) {
    return { ok: false, error: `schemaVersion must be ${PHYSICS_TOUCH_RUN_SCHEMA_VERSION}` };
  }
  if (!isNonEmptyString(raw["engineId"])) return { ok: false, error: "engineId must be a non-empty string" };
  if (!isNonEmptyString(raw["engineVersion"])) return { ok: false, error: "engineVersion must be a non-empty string" };
  if (!isNonEmptyString(raw["adapterGeneratorVersion"])) return { ok: false, error: "adapterGeneratorVersion must be a non-empty string" };
  if (!isFiniteNumber(raw["seed"])) return { ok: false, error: "seed must be a number" };
  if (!isFiniteNumber(raw["pressure"])) return { ok: false, error: "pressure must be a number" };
  if (!isFiniteNumber(raw["fixedDt"])) return { ok: false, error: "fixedDt must be a number" };
  const checkpointInterval = raw["checkpointInterval"];
  if (!Number.isInteger(checkpointInterval) || (checkpointInterval as number) <= 0) {
    return { ok: false, error: "checkpointInterval must be a positive integer" };
  }

  const inputLogRaw = raw["inputLog"];
  if (!isRecord(inputLogRaw) || !Array.isArray(inputLogRaw["entries"])) {
    return { ok: false, error: "inputLog.entries must be an array" };
  }
  const entries: PhysicsTickInput[] = [];
  for (const [index, entryRaw] of (inputLogRaw["entries"] as unknown[]).entries()) {
    const parsed = parseTickInput(entryRaw, index);
    if (typeof parsed === "string") return { ok: false, error: parsed };
    entries.push(parsed);
  }

  const checksumsRaw = raw["checksums"];
  if (!Array.isArray(checksumsRaw)) return { ok: false, error: "checksums must be an array" };
  const checksums: SnapshotChecksum[] = [];
  for (const [index, checksumRaw] of (checksumsRaw as unknown[]).entries()) {
    if (!isRecord(checksumRaw)) return { ok: false, error: `checksums[${index}] must be an object` };
    if (!Number.isInteger(checksumRaw["tick"])) return { ok: false, error: `checksums[${index}].tick must be an integer` };
    const sha256 = checksumRaw["sha256"];
    if (typeof sha256 !== "string" || !SHA256_HEX.test(sha256)) {
      return { ok: false, error: `checksums[${index}].sha256 must be 64 lowercase hex characters` };
    }
    checksums.push({ tick: checksumRaw["tick"] as number, sha256 });
  }

  return {
    ok: true,
    run: {
      schemaVersion: PHYSICS_TOUCH_RUN_SCHEMA_VERSION,
      engineId: raw["engineId"],
      engineVersion: raw["engineVersion"],
      adapterGeneratorVersion: raw["adapterGeneratorVersion"],
      seed: raw["seed"],
      pressure: raw["pressure"],
      fixedDt: raw["fixedDt"],
      checkpointInterval: checkpointInterval as number,
      inputLog: { entries },
      checksums,
    },
  };
}
