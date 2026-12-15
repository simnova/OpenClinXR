/**
 * Recompute hs1b metrics from a saved score directory without a browser.
 *
 * Default opening disc: 5 px, derived from the provisional 3 px part-line
 * width at this 480x375 measurement distance (3 * 1.5 = 4.5, rounded up to
 * an odd diameter). After main-nurse has been recaptured, derive it from that
 * saved crown mask and pass the resulting diameter to every groom:
 *
 *   mise exec -- pnpm exec tsx .../rescore-out.ts <out> \
 *     --derive-part-width-from <main-nurse>/hs1-crown-s1-visible-mask.png
 *   mise exec -- pnpm exec tsx .../rescore-out.ts <out> --disc-diameter 5
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { readMaskPng, readRgbPng } from "./png-io.js";
import {
  barePatch,
  bareRatio,
  crownRoi,
  erodeMask,
  hairMask,
  openingDiscDiameter,
  partLineWidthPx,
  streakShares,
} from "./score-math.js";

const DEFAULT_DISC_DIAMETER = 5;

type ScoreView = Record<string, unknown> & { view: string };
type ScoreFile = Record<string, unknown> & { views: ScoreView[] };

function option(args: string[], name: string): string | null {
  const index = args.indexOf(name);
  if (index < 0) return null;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value`);
  return value;
}

function parseDisc(value: string): number {
  const disc = Number(value);
  if (!Number.isInteger(disc) || disc < 1 || disc % 2 === 0) {
    throw new Error(`--disc-diameter must be a positive odd integer, got ${value}`);
  }
  return disc;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const out = args[0] ?? "";
  if (!out || out.startsWith("--")) {
    throw new Error("usage: rescore-out.ts <out> [--disc-diameter 5] [--derive-part-width-from crown-visible-mask.png]");
  }
  const explicit = option(args, "--disc-diameter");
  const deriveFrom = option(args, "--derive-part-width-from");
  if (explicit && deriveFrom) throw new Error("choose --disc-diameter or --derive-part-width-from, not both");

  let partWidthPx: number | null = null;
  let discDiameter = explicit ? parseDisc(explicit) : DEFAULT_DISC_DIAMETER;
  if (deriveFrom) {
    const source = await readMaskPng(deriveFrom);
    partWidthPx = partLineWidthPx(source.mask, source.w, source.h);
    if (partWidthPx === null) throw new Error(`no elongated part-line component found in ${deriveFrom}`);
    discDiameter = openingDiscDiameter(partWidthPx);
  }

  const scorePath = path.join(out, "score.json");
  const score = JSON.parse(await readFile(scorePath, "utf8")) as ScoreFile;
  if (!Array.isArray(score.views)) throw new Error(`${scorePath}: views missing`);
  for (const view of score.views) {
    const bareSamples: number[] = [];
    const barePatchPxSamples: number[] = [];
    const barePatchShareSamples: number[] = [];
    const streakSamples: number[] = [];
    const streakRelSamples: number[] = [];
    for (let sample = 1; sample <= 2; sample++) {
      const prefix = path.join(out, `hs1-${view.view}-s${sample}`);
      const scalp = await readMaskPng(`${prefix}-scalp-mask.png`);
      const visible = await readMaskPng(`${prefix}-visible-mask.png`);
      const hairImage = await readRgbPng(`${prefix}-hair.png`);
      if (scalp.w !== visible.w || scalp.h !== visible.h || scalp.w !== hairImage.w || scalp.h !== hairImage.h) {
        throw new Error(`${view.view}#${sample}: saved pass dimensions differ`);
      }
      const bare = bareRatio(scalp.mask, visible.mask);
      const patch = barePatch(scalp.mask, visible.mask, scalp.w, scalp.h, discDiameter);
      const hm = hairMask(hairImage);
      const roi = erodeMask(crownRoi(hm, hairImage.w, hairImage.h), hairImage.w, hairImage.h, 4);
      const streak = streakShares(hairImage, roi);
      bareSamples.push(bare.bare);
      barePatchPxSamples.push(patch.barePatchPx);
      barePatchShareSamples.push(patch.barePatchShare);
      streakSamples.push(streak.streak);
      streakRelSamples.push(streak.streakRel);
    }
    const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
    Object.assign(view, {
      bare: +mean(bareSamples).toFixed(4),
      bareSamples: bareSamples.map((value) => +value.toFixed(4)),
      bare_patch_px: +mean(barePatchPxSamples).toFixed(1),
      bare_patch_px_samples: barePatchPxSamples,
      bare_patch_share: +mean(barePatchShareSamples).toFixed(6),
      bare_patch_share_samples: barePatchShareSamples.map((value) => +value.toFixed(6)),
      opening_disc_diameter: discDiameter,
      streak: +mean(streakSamples).toFixed(4),
      streakSamples: streakSamples.map((value) => +value.toFixed(4)),
      streak_rel: +mean(streakRelSamples).toFixed(4),
      streak_rel_samples: streakRelSamples.map((value) => +value.toFixed(4)),
    });
  }
  score.opening_disc_diameter = discDiameter;
  score.part_line_width_px = partWidthPx;
  score.opening_disc_basis = partWidthPx === null ? "CLI/default" : "1.5x measured part width, ceil to odd";
  await writeFile(scorePath, `${JSON.stringify(score, null, 1)}\n`);
  process.stdout.write(`${JSON.stringify({ out, part_line_width_px: partWidthPx, opening_disc_diameter: discDiameter, views: score.views })}\n`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
