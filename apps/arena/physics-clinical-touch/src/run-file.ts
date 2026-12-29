/**
 * Physics-touch run file: the downloadable record of one palpation run.
 *
 * A run file carries the recorded input log, the seed and pressure that
 * produced it, the engine identity, and the checkpoint checksums from the
 * run itself. Opening a run replays its input log and compares the
 * replayed checksums against the file's — any difference is a mismatch.
 * Parsing/validating a run file lives in parse-run-file.ts.
 */

import type {
  InputLog,
  SnapshotChecksum,
} from "@openclinxr/physics-touch-contract";

export const PHYSICS_TOUCH_RUN_SCHEMA_VERSION =
  "openclinxr.physics-touch-run.v1" as const;

export type PhysicsTouchRunFile = {
  schemaVersion: typeof PHYSICS_TOUCH_RUN_SCHEMA_VERSION;
  engineId: string;
  engineVersion: string;
  adapterGeneratorVersion: string;
  seed: number;
  pressure: number;
  fixedDt: number;
  checkpointInterval: number;
  inputLog: InputLog;
  checksums: SnapshotChecksum[];
};

export function buildPhysicsTouchRunFile(input: {
  engineId: string;
  engineVersion: string;
  adapterGeneratorVersion: string;
  seed: number;
  pressure: number;
  fixedDt: number;
  checkpointInterval: number;
  inputLog: InputLog;
  checksums: SnapshotChecksum[];
}): PhysicsTouchRunFile {
  return {
    schemaVersion: PHYSICS_TOUCH_RUN_SCHEMA_VERSION,
    engineId: input.engineId,
    engineVersion: input.engineVersion,
    adapterGeneratorVersion: input.adapterGeneratorVersion,
    seed: input.seed,
    pressure: input.pressure,
    fixedDt: input.fixedDt,
    checkpointInterval: input.checkpointInterval,
    inputLog: input.inputLog,
    checksums: input.checksums,
  };
}

export type ChecksumComparisonRow = {
  tick: number;
  expectedSha256: string | null;
  actualSha256: string | null;
  match: boolean;
};

export type ChecksumComparison = {
  identical: boolean;
  rows: ChecksumComparisonRow[];
};

/**
 * Compare two checkpoint checksum lists tick by tick. Identical only when
 * both lists cover exactly the same ticks with exactly the same digests.
 */
export function compareChecksums(
  expected: readonly SnapshotChecksum[],
  actual: readonly SnapshotChecksum[],
): ChecksumComparison {
  const expectedByTick = new Map(expected.map((c) => [c.tick, c.sha256]));
  const actualByTick = new Map(actual.map((c) => [c.tick, c.sha256]));
  const ticks = [...new Set([...expectedByTick.keys(), ...actualByTick.keys()])].sort((a, b) => a - b);
  const rows: ChecksumComparisonRow[] = ticks.map((tick) => {
    const expectedSha256 = expectedByTick.get(tick) ?? null;
    const actualSha256 = actualByTick.get(tick) ?? null;
    return {
      tick,
      expectedSha256,
      actualSha256,
      match: expectedSha256 !== null && expectedSha256 === actualSha256,
    };
  });
  return {
    identical: rows.length > 0 && rows.every((row) => row.match),
    rows,
  };
}
