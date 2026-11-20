/**
 * MiniMax H3 case skin station: plans a case-unique MakeHuman skin (hm08 UV albedo, derived
 * normal and roughness, .mhmat) for one adult actor, refusing minors, unknown tone tokens and
 * estimates above the spend cap. `src/run-case.ts` runs the Python and Blender stages. The package publishes
 * nothing: it is a CLI until the embed slice registers the station.
 * Design: docs/designs/minimax-h3-skin-station.md.
 */
// Sources read by path from the repo root:
//   - phenotypes: packages/openclinxr/scenario-fixtures/generated/actor-phenotype.v1.json
//   - tone tokens: tools/openclinxr/asset-pipeline/reference-set/reference_constants.json
import { readFileSync } from "node:fs";
import path from "node:path";
import { repoRoot } from "@openclinxr/factory-station-core/runner";

export const PHENOTYPES_REL = "packages/openclinxr/scenario-fixtures/generated/actor-phenotype.v1.json";
export const TONE_TOKENS_REL = "tools/openclinxr/asset-pipeline/reference-set/reference_constants.json";
export const SKINS_DIR_REL = ".openclinxr-local/provider-cache/skins/sources/makehuman-skins01/extracted";
export const DEFAULT_MAX_USD = 3.0;

/** Crop units per actor: face (largest island) plus hand and forearm islands per side. */
export const UNITS_PER_ACTOR = 5;
export const N_PER_CALL = 4;
export const PORTRAIT_N = 2;
/**
 * 1K output is about one output pixel per atlas texel on the face (bbox 844 x 1305 texels) and
 * hands; the composite cannot hold more detail than the 4096 atlas, so 2K buys no detail.
 */
export const RESOLUTION = "1K";
/**
 * Measured 2026-11-20 on round 1 (11 calls, $1.85): completion tokens = output pixels / 256 at
 * $3.80/M (a 1K square image bills 4096); prompt tokens at $1.83/M are billed once per OUTPUT
 * image, about 8000 per 2048-px crop or guide reference and 2500 for the route B portrait.
 */
export const TOKENS_PER_OUTPUT_IMAGE = (1024 * 1024) / 256;
export const TOKENS_PER_REFERENCE = 8000;
export const TOKENS_PER_PORTRAIT_REFERENCE = 2500;
export const USD_PER_OUTPUT_TOKEN = 3.8e-6;
export const USD_PER_INPUT_TOKEN = 1.83e-6;
/**
 * Route D sends 1024-px crop and guide and 1536 x 768 turnarounds. Measured 2026-11-20 (run4,
 * 3 edit calls of 4 images): 70913..80304 prompt tokens per call, 4432..5019 per reference per
 * output image including the enhanced prompt text. 2500 (scaled by pixel area) under-estimated
 * the round by 34% ($0.44 planned, $0.665 billed).
 */
export const TOKENS_PER_D_REFERENCE = 5000;
export const D_REFERENCES = 4;
export const TURNAROUND_N = 2;
const UNIT_ID = /^(face|forearm_hand_[LR]-\d+)$/;

export type Route = "A" | "B" | "D";
export type Phenotype = Record<string, unknown> & { age?: number; skin_tone?: string; gender_presentation?: string };

export type CostEstimate = {
  outputImages: number;
  referenceImages: number;
  outputUsd: number;
  inputUsd: number;
  totalUsd: number;
};

export type MinimaxSkinPlan = {
  caseId: string;
  actorId: string;
  phenotype: Phenotype;
  sex: "female" | "male";
  toneToken: string;
  toneLab: [number, number, number];
  skinsDir: string;
  routes: Route[];
  /** Unit ids sent to the provider; absent = every unit regions.py emits. */
  units?: string[];
  /** Route D turnaround clothing: minimal underwear only (unclothed removed 2026-11-20). */
  turnaroundWear?: "underwear";
  n: number;
  resolution: string;
  maxUsd: number;
  unitsEstimate: number;
  costEstimate: CostEstimate;
};

export type PlanInput = {
  caseId: string;
  actorId: string;
  route: Route | "both";
  maxUsd?: number;
  units?: string[];
  turnaroundWear?: "underwear";
};

export type PlanSources = {
  phenotypes: { entries: Record<string, Record<string, { phenotype?: Phenotype }>> };
  toneTokens: Record<string, [number, number, number]>;
};

export type PlanResult = { status: "plan"; plan: MinimaxSkinPlan } | { status: "issues"; issues: string[] };

export function loadPlanSources(root = repoRoot()): PlanSources {
  const phenotypes = JSON.parse(readFileSync(path.join(root, PHENOTYPES_REL), "utf8")) as PlanSources["phenotypes"];
  const constants = JSON.parse(readFileSync(path.join(root, TONE_TOKENS_REL), "utf8")) as {
    tone_tokens: PlanSources["toneTokens"];
  };
  return { phenotypes, toneTokens: constants.tone_tokens };
}

/** Encoded sRGB (0..1) to CIELAB D65, the formula skinlib.to_lab reimplements from skimage. */
export function srgbToLab(rgb: readonly [number, number, number]): [number, number, number] {
  const lin = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const [r, g, b] = lin as [number, number, number];
  const x = (0.412453 * r + 0.35758 * g + 0.180423 * b) / 0.95047;
  const y = 0.212671 * r + 0.71516 * g + 0.072169 * b;
  const z = (0.019334 * r + 0.119193 * g + 0.950227 * b) / 1.08883;
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  const round = (v: number): number => Math.round(v * 1e4) / 1e4;
  return [round(116 * fy - 16), round(500 * (fx - fy)), round(200 * (fy - fz))];
}

export function sexOf(genderPresentation: string | undefined): "female" | "male" | null {
  if (!genderPresentation) return null;
  if (genderPresentation.startsWith("adult_female")) return "female";
  if (genderPresentation.startsWith("adult_male")) return "male";
  return null;
}

export function estimateCost(routes: readonly Route[], units = UNITS_PER_ACTOR, n = N_PER_CALL): CostEstimate {
  let outputImages = 0;
  let referenceImages = 0;
  let inputTokens = 0;
  for (const route of routes) {
    if (route === "D") {
      outputImages += units * n + TURNAROUND_N;
      referenceImages += units * D_REFERENCES;
      inputTokens += units * n * D_REFERENCES * TOKENS_PER_D_REFERENCE;
      continue;
    }
    const perImage = 2 * TOKENS_PER_REFERENCE + (route === "B" ? TOKENS_PER_PORTRAIT_REFERENCE : 0);
    outputImages += units * n;
    referenceImages += units * (route === "B" ? 3 : 2);
    inputTokens += units * n * perImage;
    if (route === "B") outputImages += PORTRAIT_N;
  }
  const outputUsd = outputImages * TOKENS_PER_OUTPUT_IMAGE * USD_PER_OUTPUT_TOKEN;
  const inputUsd = inputTokens * USD_PER_INPUT_TOKEN;
  const cents = (v: number): number => Math.round(v * 1e4) / 1e4;
  return { outputImages, referenceImages, outputUsd: cents(outputUsd), inputUsd: cents(inputUsd), totalUsd: cents(outputUsd + inputUsd) };
}

export function planMinimaxSkin(input: PlanInput, sources: PlanSources = loadPlanSources()): PlanResult {
  const issues: string[] = [];
  const actor = sources.phenotypes.entries[input.caseId]?.[input.actorId];
  if (!actor?.phenotype) {
    return { status: "issues", issues: [`unknown case or actor: ${input.caseId}/${input.actorId}`] };
  }
  const phenotype = actor.phenotype;
  if (typeof phenotype.age !== "number") issues.push("phenotype.age is missing");
  else if (phenotype.age < 18) issues.push(`phenotype.age ${phenotype.age} < 18: minors are not sent to a hosted provider`);
  const token = phenotype.skin_tone;
  const rgb = token === undefined ? undefined : sources.toneTokens[token];
  if (rgb === undefined) issues.push(`skin_tone ${String(token)} is not a tone token in ${TONE_TOKENS_REL}`);
  const sex = sexOf(phenotype.gender_presentation);
  if (sex === null) issues.push(`gender_presentation ${String(phenotype.gender_presentation)} is not adult_female* or adult_male*`);
  const routes: Route[] = input.route === "both" ? ["A", "B"] : [input.route];
  const maxUsd = input.maxUsd ?? DEFAULT_MAX_USD;
  const units = input.units;
  if (units !== undefined) {
    const bad = units.filter((u) => !UNIT_ID.test(u));
    if (units.length === 0 || bad.length > 0) issues.push(`units ${JSON.stringify(units)}: expected face or forearm_hand_<L|R>-<n>`);
  }
  const costEstimate = estimateCost(routes, units?.length ?? UNITS_PER_ACTOR);
  if (costEstimate.totalUsd > maxUsd) {
    issues.push(`cost estimate $${costEstimate.totalUsd.toFixed(2)} exceeds --max-usd ${maxUsd.toFixed(2)}`);
  }
  if (issues.length > 0 || rgb === undefined || sex === null || token === undefined) return { status: "issues", issues };
  return {
    status: "plan",
    plan: {
      caseId: input.caseId,
      actorId: input.actorId,
      phenotype,
      sex,
      toneToken: token,
      toneLab: srgbToLab(rgb),
      skinsDir: SKINS_DIR_REL,
      routes,
      ...(units === undefined ? {} : { units }),
      ...(input.turnaroundWear === undefined ? {} : { turnaroundWear: input.turnaroundWear }),
      n: N_PER_CALL,
      resolution: RESOLUTION,
      maxUsd,
      unitsEstimate: units?.length ?? UNITS_PER_ACTOR,
      costEstimate,
    },
  };
}
