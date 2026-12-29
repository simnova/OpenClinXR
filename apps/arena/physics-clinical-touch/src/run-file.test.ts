import { describe, expect, it } from "vitest";
import { parsePhysicsTouchRunFile } from "./parse-run-file.js";
import {
  buildPhysicsTouchRunFile,
  compareChecksums,
  type PhysicsTouchRunFile,
} from "./run-file.js";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

function sampleRun(): PhysicsTouchRunFile {
  return buildPhysicsTouchRunFile({
    engineId: "rapier",
    engineVersion: "0.19.3",
    adapterGeneratorVersion: "0.2.0",
    seed: 1234,
    pressure: 1.2,
    fixedDt: 1 / 60,
    checkpointInterval: 30,
    inputLog: {
      entries: [
        {
          tick: 0,
          handedness: "right",
          jointPoses: [
            {
              jointId: "wrist",
              position: { x: 0, y: 0.8, z: 0.6 },
              rotation: { x: 0, y: 0, z: 0, w: 1 },
            },
          ],
          pinchStrength: 0,
          contactRegionId: null,
        },
      ],
    },
    checksums: [{ tick: 0, sha256: SHA_A }],
  });
}

describe("physics-touch run file", () => {
  it("round-trips build → JSON → parse", () => {
    const run = sampleRun();
    const parsed = parsePhysicsTouchRunFile(JSON.stringify(run));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.run).toEqual(run);
    }
  });

  it("rejects non-JSON text", () => {
    const parsed = parsePhysicsTouchRunFile("not json");
    expect(parsed.ok).toBe(false);
  });

  it("rejects a wrong schemaVersion", () => {
    const run = { ...sampleRun(), schemaVersion: "openclinxr.physics-touch-run.v0" };
    const parsed = parsePhysicsTouchRunFile(JSON.stringify(run));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error).toContain("schemaVersion");
    }
  });

  it("rejects a malformed checksum digest", () => {
    const run = sampleRun();
    run.checksums = [{ tick: 0, sha256: "xyz" }];
    const parsed = parsePhysicsTouchRunFile(JSON.stringify(run));
    expect(parsed.ok).toBe(false);
  });

  it("rejects a malformed input-log entry", () => {
    const run = sampleRun();
    const broken = {
      ...run,
      inputLog: { entries: [{ tick: "zero" }] },
    };
    const parsed = parsePhysicsTouchRunFile(JSON.stringify(broken));
    expect(parsed.ok).toBe(false);
  });
});

describe("compareChecksums", () => {
  it("reports identical when every tick and digest match", () => {
    const checksums = [
      { tick: 0, sha256: SHA_A },
      { tick: 30, sha256: SHA_B },
    ];
    const comparison = compareChecksums(checksums, [...checksums]);
    expect(comparison.identical).toBe(true);
    expect(comparison.rows).toEqual([
      { tick: 0, expectedSha256: SHA_A, actualSha256: SHA_A, match: true },
      { tick: 30, expectedSha256: SHA_B, actualSha256: SHA_B, match: true },
    ]);
  });

  it("reports a mismatch when one digest differs", () => {
    const comparison = compareChecksums(
      [{ tick: 0, sha256: SHA_A }],
      [{ tick: 0, sha256: SHA_B }],
    );
    expect(comparison.identical).toBe(false);
    expect(comparison.rows[0]?.match).toBe(false);
  });

  it("reports a mismatch when a tick is missing on either side", () => {
    const comparison = compareChecksums(
      [
        { tick: 0, sha256: SHA_A },
        { tick: 30, sha256: SHA_B },
      ],
      [{ tick: 0, sha256: SHA_A }],
    );
    expect(comparison.identical).toBe(false);
    expect(comparison.rows).toHaveLength(2);
    expect(comparison.rows[1]).toEqual({
      tick: 30,
      expectedSha256: SHA_B,
      actualSha256: null,
      match: false,
    });
  });

  it("does not report identical for two empty lists", () => {
    expect(compareChecksums([], []).identical).toBe(false);
  });
});
