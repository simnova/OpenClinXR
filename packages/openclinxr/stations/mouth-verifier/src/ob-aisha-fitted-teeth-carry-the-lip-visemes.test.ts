/**
 * RED for AISHA-FITTED-TEETH-VISEMES: the shipped Aisha GLB carries no
 * fitted-teeth lip-viseme targets, so its teeth cannot follow the lips.
 *
 * - G0 the fitted-teeth target names deep-equal the coupler ORDER constant
 *   (module-private ORDER in couple-fitted-teeth-to-lip-viseme.ts, cited by
 *   name: it is not exported). This also pins exactly one viseme_aa
 *   (coordinator carry-over: with duplicate names the helper zeroes the
 *   first slot while the runtime drives the last).
 * - G1 the teeth viseme_aa morph contribution is below -0.05 mm.
 * - CW1 rest sil tongue-tip-minus-crown stays within 0.05 mm of the pre-fix
 *   pin (the shipped GLB is the town square: rest geometry must not move).
 *
 * CW3 (every other accessor byte-identical to a September pre-image) is gone: the
 * teeth fix it guarded landed, and it refused any later repair of the body or clothes.
 *
 * Only two numeric thresholds exist: TOL_MM 0.05 below, sourced from the
 * landed R1 TOL of the-tongue-channel-reads test ("R1 fresh-read"). G0 is an
 * exact deep-equal; CW3 is exact byte identity.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { applyNamedSpeechVisemes } from "@openclinxr/xr-dialogue/package-viseme";
import { describe, expect, it } from "vitest";
import {
  loadHeadlessScene,
  lowerArchIndices,
  measureTeethAaContribution,
} from "./index.js";
import { tongueTipMinusIncisor } from "./tongue-channel.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..");
const AISHA_GLB = join(REPO_ROOT, "apps/ui-xr/public/generated-humanoids/mpfb-ob-patient-aisha.glb");
// Coupler ORDER constant (couple-fitted-teeth-to-lip-viseme.ts, module-private:
// cited by name because it is not exported).
const COUPLER_ORDER = [
  "viseme_aa",
  "viseme_E",
  "viseme_I",
  "viseme_O",
  "viseme_U",
  "viseme_FF",
  "viseme_PP",
];
// Pre-fix rest sil tip-minus-crown, mm, unrounded. Source: S0 prefix.json
// (S0c landed-channel probe on the shipped Aisha GLB); the store is
// machine-local so the value is a literal here, never read at test time.
// TOL below is the landed R1 TOL (the-tongue-channel-reads test, "R1 fresh-read").
// Re-pinned on the 2026-12-15 Anny-rebuilt body (was 2.743145412381722 on the old body); the
// rest tongue tip now sits 0.60 mm behind the incisor crown.
const PREFIX_REST_SIL_DIFF_MM = -0.5956957838897381;
const TOL_MM = 0.05;
// S0-measured contributions beside the Aisha value (not gated): Kevin
// -5.048165122516963, physician -5.073511817019721, via the same
// measureTeethAaContribution helper the clause-(3) test asserts the split with
// ("clause (3): teeth viseme_aa presence matches the contribution split on
// every actor").
const KEVIN_CONTRIBUTION_MM = -5.048165122516963;
const PHYSICIAN_CONTRIBUTION_MM = -5.073511817019721;

type Document = {
  meshes: Array<{ name?: string; extras?: { targetNames?: string[] } }>;
};
type ParsedGlb = { document: Document; binary: Buffer };

function parseGlbBytes(raw: Buffer, label: string): ParsedGlb {
  if (raw.readUInt32LE(0) !== 0x46546c67 || raw.readUInt32LE(4) !== 2) {
    throw new Error(`${label}: expected GLB v2`);
  }
  const jsonLength = raw.readUInt32LE(12);
  if (raw.readUInt32LE(16) !== 0x4e4f534a) throw new Error(`${label}: missing JSON chunk`);
  const document = JSON.parse(raw.subarray(20, 20 + jsonLength).toString("utf8")) as Document;
  const binHeader = 20 + jsonLength;
  if (raw.readUInt32LE(binHeader + 4) !== 0x004e4942) throw new Error(`${label}: missing BIN chunk`);
  const binLength = raw.readUInt32LE(binHeader);
  return { document, binary: raw.subarray(binHeader + 8, binHeader + 8 + binLength) };
}

function fittedTeethTargetNames(document: Document): string[] {
  const mesh = document.meshes.find((item) => /fitted_teeth/i.test(item.name ?? ""));
  if (!mesh) throw new Error("no fitted-teeth mesh (/fitted_teeth/i) in Aisha GLB");
  return [...((mesh.extras?.targetNames ?? []) as string[])];
}

describe("ob aisha fitted teeth carry the lip visemes", () => {
  it("G0 fitted-teeth target names deep-equal the coupler ORDER", () => {
    const { document } = parseGlbBytes(readFileSync(AISHA_GLB), "shipped Aisha GLB");
    expect(fittedTeethTargetNames(document)).toEqual(COUPLER_ORDER);
  });

  it("G1 teeth viseme_aa contribution is below -0.05 mm", async () => {
    const contrib = await measureTeethAaContribution(AISHA_GLB);
    // eslint-disable-next-line no-console
    console.log(
      `G1 aisha contribution=${contrib.contribution} ` +
        `(kevin ${KEVIN_CONTRIBUTION_MM}, physician ${PHYSICIAN_CONTRIBUTION_MM}, not gated) ` +
        `present=${contrib.present} shipped=${contrib.shippedDispDiffZ} zeroed=${contrib.zeroedDispDiffZ}`,
    );
    expect(contrib.contribution).toBeLessThan(-TOL_MM);
  }, 180_000);

  it("CW1 rest sil tip-minus-crown stays within 0.05 mm of the pre-fix pin", async () => {
    const scene = await loadHeadlessScene(AISHA_GLB);
    const drive = applyNamedSpeechVisemes({ root: scene.root }, 0);
    expect(drive.activeTargetName, "sil drive active target").toBe("viseme_sil");
    const arch = lowerArchIndices(scene.teeth, scene.jawBone);
    const { diffMm } = tongueTipMinusIncisor(scene, arch);
    // eslint-disable-next-line no-console
    console.log(`CW1 rest sil tip-minus-crown=${diffMm} prefix=${PREFIX_REST_SIL_DIFF_MM}`);
    expect(Math.abs(diffMm - PREFIX_REST_SIL_DIFF_MM)).toBeLessThanOrEqual(TOL_MM);
  }, 180_000);
});
