/**
 * Geometric lip-rounding gate (lip-rounding-geometric-gate card, aisha-parity).
 *
 * Headless replacement for the pixel fissure instrument: lateral-10 mouth
 * narrowing O/U vs E, driver on vs off, on all 4 GLBs. Known-good is the
 * s1/rig probe (store lip-rounding/s1/rig/rig-probe.json).
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { loadHeadlessScene, type HeadlessScene } from "./headless-scene.js";
import {
  assertPositiveSpan,
  narrowPct,
  pickLateral10,
  roundingGatePasses,
  widthMm,
  type Lateral10,
} from "./lip-rounding-extent.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..");
/** Frozen copy of the production rounding rows (unpublished upstream, ID3). */
const FROZEN_LIP_ROUNDING_ROWS = [
  { viseme: "O", bone: "oris04.L", channel: "x", fullMm: 6, source: "lb-probe T1-O outer -31.1% hw 0.175 bulge -3.1 lower 0" },
  { viseme: "O", bone: "oris04.R", channel: "x", fullMm: -6, source: "lb-probe T1-O outer -31.1% hw 0.175 bulge -3.1 lower 0" },
  { viseme: "O", bone: "oris01", channel: "z", fullMm: 3, source: "lb-probe T1-O lower-lip forward (oris01 owns lower lip)" },
  { viseme: "O", bone: "oris05", channel: "z", fullMm: 1, source: "lb-probe T1-O bulge at morph floor vs +7.1 at z2.5" },
  { viseme: "U", bone: "oris04.L", channel: "x", fullMm: 6, source: "lb-probe T1-U outer -18.6% hw 0.156 bulge -1.4 lower 0" },
  { viseme: "U", bone: "oris04.R", channel: "x", fullMm: -6, source: "lb-probe T1-U outer -18.6% hw 0.156 bulge -1.4 lower 0" },
  { viseme: "U", bone: "oris01", channel: "z", fullMm: 3, source: "lb-probe T1-U lower-lip forward (oris01 owns lower lip)" },
  { viseme: "U", bone: "oris05", channel: "z", fullMm: 1, source: "lb-probe T1-U bulge at morph floor vs +11.3 at z2.5" },
  { viseme: "CH", bone: "oris04.L", channel: "x", fullMm: 5, source: "lb-probe CH-E outer -18.6% hw 0.173 bulge +2.6 lower 0" },
  { viseme: "CH", bone: "oris04.R", channel: "x", fullMm: -5, source: "lb-probe CH-E outer -18.6% hw 0.173 bulge +2.6 lower 0" },
  { viseme: "CH", bone: "oris01", channel: "z", fullMm: 2, source: "lb-probe CH-E lower-lip forward" },
  { viseme: "CH", bone: "oris05", channel: "z", fullMm: 2, source: "lb-probe CH-E fwd to E plane; z2.5 breaches bulge" },
  { viseme: "RR", bone: "oris04.L", channel: "x", fullMm: 6, source: "lb-probe RR-F outer -12.7% hw 0.131 bulge -1.3 lower 0" },
  { viseme: "RR", bone: "oris04.R", channel: "x", fullMm: -6, source: "lb-probe RR-F outer -12.7% hw 0.131 bulge -1.3 lower 0" },
  { viseme: "RR", bone: "oris01", channel: "z", fullMm: 2, source: "lb-probe RR-F lower-lip forward" },
  { viseme: "RR", bone: "oris05", channel: "z", fullMm: 3, source: "lb-probe RR-F fwd -12 to -8; +4 needs ~+15 bulge" },
] as const;

/** cap55 purse pick as literals (upstream table unpublished, ID3). */
const PICK_PURSE_TABLE: Parameters<typeof narrowPct>[5] = [
  { viseme: "O", key: "mouth-pursing", weight: 0.5, source: "cap55 b1-pick-ruling.md 2026-11-22; b1/sweep-split.json arm P w=0.5" },
  { viseme: "O", key: "mouth-protusion", weight: 0, source: "cap55 b1-pick-ruling.md 2026-11-22; b1/sweep-split.json arm P w=0.5" },
  { viseme: "U", key: "mouth-pursing", weight: 0.5, source: "cap55 b1-pick-ruling.md 2026-11-22; b1/sweep-split.json arm P w=0.5" },
  { viseme: "U", key: "mouth-protusion", weight: 0, source: "cap55 b1-pick-ruling.md 2026-11-22; b1/sweep-split.json arm P w=0.5" },
];

const ASSETS = [
  "mpfb-peds-parent-aisha",
  "mpfb-ob-patient-aisha",
  "mpfb-peds-nurse-kevin",
  "mpfb-clinical-physician-adult",
] as const;

const scenes = new Map<string, HeadlessScene>();
const laterals = new Map<string, Lateral10>();

beforeAll(async () => {
  for (const asset of ASSETS) {
    const scene = await loadHeadlessScene(
      join(REPO_ROOT, `apps/ui-xr/public/generated-humanoids/${asset}.glb`),
    );
    scenes.set(asset, scene);
    laterals.set(asset, pickLateral10(scene));
  }
}, 120_000);

function setup(asset: string): { scene: HeadlessScene; lateral: Lateral10 } {
  const scene = scenes.get(asset);
  const lateral = laterals.get(asset);
  expect(scene, `no scene for ${asset}`).toBeDefined();
  expect(lateral, `no lateral10 for ${asset}`).toBeDefined();
  return { scene: scene!, lateral: lateral! };
}

describe("lip rounding geometric gate", () => {
  it("GATE narrowPct O and U >= 15 driver ON, all 4", () => {
    // source: 15% = lip-rounding gate of tsk_9a976f35c41a0f94 (cap54); known-good O 22.8-25.2 U 20.7-24.2 (store s1/rig/rig-probe.json sha 226a7df3)
    for (const asset of ASSETS) {
      const { scene, lateral } = setup(asset);
      const o = narrowPct(scene, lateral, "O", "on");
      const u = narrowPct(scene, lateral, "U", "on");
      expect(roundingGatePasses(o, u), `${asset} O ${o.toFixed(2)} U ${u.toFixed(2)}`).toBe(true);
    }
  }, 120_000);

  it("CW-DELTA narrowPct(on) - narrowPct(off) >= 5 pp O and U, all 4", () => {
    // source: card tsk_48915702ffcadd1e (B1 raises driver OFF to 17.9-24.1, so the old < 15 OFF bar is replaced by the on-off delta; GATE >= 15 driver ON above stays in force).
    for (const asset of ASSETS) {
      const { scene, lateral } = setup(asset);
      const onO = narrowPct(scene, lateral, "O", "on");
      const offO = narrowPct(scene, lateral, "O", "off");
      const onU = narrowPct(scene, lateral, "U", "on");
      const offU = narrowPct(scene, lateral, "U", "off");
      expect(onO - offO, `${asset} O delta on ${onO.toFixed(2)} off ${offO.toFixed(2)}`).toBeGreaterThanOrEqual(5);
      expect(onU - offU, `${asset} U delta on ${onU.toFixed(2)} off ${offU.toFixed(2)}`).toBeGreaterThanOrEqual(5);
    }
  }, 120_000);

  it("CW-E |width(E,on) - width(E,off)| <= 0.01 mm, all 4", () => {
    // source: driver adds 0 at E (old card CW-b); measured 0.00 mm.
    for (const asset of ASSETS) {
      const { scene, lateral } = setup(asset);
      const on = widthMm(scene, lateral, "E", "on");
      const off = widthMm(scene, lateral, "E", "off");
      expect(Math.abs(on - off), `${asset} E width on vs off`).toBeLessThanOrEqual(0.01);
    }
  }, 120_000);

  it("CW-Z with a zeroed table, the GATE predicate is false on all 4", () => {
    const zeroed = FROZEN_LIP_ROUNDING_ROWS.map((row) => ({ ...row, fullMm: 0 }));
    // source: HANDBACK-5 F2 — purse-undefined leaves production's own purse
    // write in force, so a zeroed driver must zero the purse morphs too.
    const zeroPurse = PICK_PURSE_TABLE.map((row) => ({ ...row, weight: 0 }));
    for (const asset of ASSETS) {
      const { scene, lateral } = setup(asset);
      const o = narrowPct(scene, lateral, "O", "on", zeroed, zeroPurse);
      const u = narrowPct(scene, lateral, "U", "on", zeroed, zeroPurse);
      expect(Number.isFinite(o) && Number.isFinite(u), `${asset} zeroed narrowPct finite`).toBe(true);
      const gate = roundingGatePasses(o, u);
      if (asset === "mpfb-peds-nurse-kevin") {
        const on = narrowPct(scene, lateral, "U", "on");
        // eslint-disable-next-line no-console
        console.log(`CW-Z kevin U narrowPct on=${on.toFixed(2)} zeroed=${u.toFixed(2)}`);
      }
      expect(gate, `${asset} GATE predicate with zeroed table (O ${o.toFixed(2)}, U ${u.toFixed(2)})`).toBe(
        false,
      );
    }
  }, 120_000);
  it("CW-X widthMm refuses a non-positive span", () => {
    // source: C1 crossed-corner probe (kevin U -21.69 mm -> 152.82%); assertPositiveSpan is the F1 bar.
    expect(() => assertPositiveSpan(-21.69)).toThrow("not a positive finite width");
    expect(() => assertPositiveSpan(0)).toThrow("not a positive finite width");
    expect(assertPositiveSpan(46.6)).toBe(46.6);
  });
});
