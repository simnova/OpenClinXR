/**
 * Compile identity: the canonical program hash and the five-input deterministic
 * seed derivation's identity block. Split from compile-scenario-motion (which
 * keeps the touch-row translation) so the seed/identity surface lives with the
 * program vocabulary it hashes; code moved unchanged (RI17 extraction).
 */
import { createHash } from "node:crypto";
import { deriveDeterministicVariationSeed } from "../trajectory/deterministic-variation.js";

import type { MotionProgram } from "../motion-program.js";

/**
 * The compiler identity versions. Part of the five-input seed material (card tsk_89fca85c7700ae13):
 * bumping either is a deliberate seed-changing edit, so the seed a clip was compiled under names
 * the exact compiler and primitive library that produced it.
 */
export const MOTION_COMPILER_VERSION = "openclinxr.motion-compiler.v1";
export const PRIMITIVE_LIBRARY_VERSION = "openclinxr.primitive-library.v1";

/** The exact `compileIdentity` block the canonical clip carries (keystone shape, field for field). */
export type DeterministicCompileIdentity = {
  compilerVersion: string;
  primitiveLibraryVersion: string;
  variationIndex: number;
  deterministicSeed: string;
};

/**
 * Canonical JSON: recursive key-sorted serialisation, so the same object hashes identically
 * regardless of the order its keys were created in.
 */
function canonicalJson(value: unknown): string {
  if (value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort((a, b) => Number(a > b) - Number(a < b));
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * The canonical hash of a MotionProgram's stable content. The deterministicSeed is EXCLUDED: the
 * seed is derived FROM this hash (self-reference would be circular), and it is itself a pure
 * function of the stable content, so two valid programs cannot differ only in seed.
 */
export function canonicalMotionProgramHash(program: MotionProgram): string {
  const { deterministicSeed: _seed, ...stable } = program;
  return createHash("sha256").update(canonicalJson(stable)).digest("hex");
}

/**
 * The compile identity for a program compiled against a rig: the exact `compileIdentity` block the
 * clip carries, seeded by the canonical five-input derivation. The compile entry consumes this so
 * the string recorded on the clip is the SAME string each primitive receives via
 * `PrimitiveRequest.seed`.
 */
export function deterministicCompileIdentity(args: {
  program: MotionProgram;
  skeletonProfileHash: string;
  variationIndex?: number;
}): DeterministicCompileIdentity {
  const variationIndex = args.variationIndex ?? 0;
  return {
    compilerVersion: MOTION_COMPILER_VERSION,
    primitiveLibraryVersion: PRIMITIVE_LIBRARY_VERSION,
    variationIndex,
    deterministicSeed: deriveDeterministicVariationSeed({
      motionProgramHash: canonicalMotionProgramHash(args.program),
      skeletonProfileHash: args.skeletonProfileHash,
      compilerVersion: MOTION_COMPILER_VERSION,
      primitiveLibraryVersion: PRIMITIVE_LIBRARY_VERSION,
      variationIndex,
    }),
  };
}
