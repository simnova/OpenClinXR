/**
 * garment-table.ts — G1: the ONE repo garment table, read from the tool.
 *
 * Names, slots and waist classes come from GARMENTS_BY_FILE in the MPFB
 * materializer (describeArgparse captures it beside the *_BY_REFERENCE
 * tables); fit-test status comes from GARMENT_FIT_OK beside it in the same
 * file. Nothing here re-declares a garment: compile, the draft and (via
 * choiceLabels on the compiled params) the recipe page all read this one
 * joined view, so a garment can never be offered under another garment's
 * name or past a failed fit test.
 */
import { describeTool } from "./describe.js";
import { mpfbBakeStep } from "./steps/mpfb-bake.js";

export type GarmentRow = {
  /** .mhclo basename the choice lists use (hospital_gown has none). */
  file: string;
  /** Plain garment token: basename without .mhclo. */
  token: string;
  library: string;
  slot: "upper" | "lower" | "shoe";
  klass: "tucked" | "loose" | "dress";
  plain: string;
  /** F3b fit test passed (see GARMENT_FIT_OK in the materializer). */
  fitOk: boolean;
};

let cached: Map<string, GarmentRow> | undefined;

export function garmentTable(): ReadonlyMap<string, GarmentRow> {
  if (cached !== undefined) return cached;
  const desc = describeTool(mpfbBakeStep.tool);
  const byFile = (desc.tables?.["GARMENTS_BY_FILE"] ?? {}) as Record<string, unknown>;
  const fitOk = (desc.tables?.["GARMENT_FIT_OK"] ?? {}) as Record<string, unknown>;
  const out = new Map<string, GarmentRow>();
  for (const [file, raw] of Object.entries(byFile)) {
    if (!Array.isArray(raw) || raw.length < 4) continue;
    const [library, slot, klass, plain] = raw as [string, string, string, string];
    const row: GarmentRow = {
      file,
      token: file.replace(/\.mhclo$/i, ""),
      library,
      slot: slot as GarmentRow["slot"],
      klass: klass as GarmentRow["klass"],
      plain,
      fitOk: fitOk[file] === true,
    };
    out.set(file.toLowerCase(), row);
  }
  cached = out;
  return out;
}

/** Row for a choice token or a resolved .mhclo path, else undefined. */
export function garmentRowForToken(token: string): GarmentRow | undefined {
  const base = token.split("/").filter((part) => part.length > 0).at(-1) ?? token;
  const file = base.toLowerCase().endsWith(".mhclo") ? base.toLowerCase() : `${base.toLowerCase()}.mhclo`;
  return garmentTable().get(file) ?? garmentTable().get(base.toLowerCase());
}

/** True when the token names a garment that passed the F3b fit test. */
export function garmentFitOk(token: string): boolean {
  return garmentRowForToken(token)?.fitOk === true;
}
