/**
 * garment-table.ts — G1/J1: the ONE repo garment table, read from the tool.
 *
 * Names, slots, waist classes AND offer status all come from the fifth field
 * of GARMENTS_BY_FILE in the MPFB materializer (describeArgparse captures it
 * beside the *_BY_REFERENCE tables). Nothing here re-declares a garment:
 * compile, the draft and (via choiceLabels on the compiled params) the
 * recipe page all read this one joined view, so a garment can never be
 * offered under another garment's name, past a failed fit measure, or as a
 * top when it must be worn over a scrub top (lab coats).
 *
 * Fifth-field status (J1-1): "pass..." / "fail: <reason>" / "worn over a
 * scrub top..." -- only "pass" rows are offerable as a garment choice.
 */
import { describeTool } from "./describe.js";
import { mpfbBakeStep } from "./steps/mpfb-bake.js";

export type GarmentStatus = "pass" | "fail" | "worn over a scrub top";

export type GarmentRow = {
  /** .mhclo basename the choice lists use (hospital_gown has none). */
  file: string;
  /** Plain garment token: basename without .mhclo. */
  token: string;
  library: string;
  slot: "upper" | "lower" | "shoe";
  klass: "tucked" | "loose" | "dress";
  plain: string;
  /** Raw fifth field of the materializer row (status + reason). */
  offer: string;
  /** Status parsed from the fifth field's plain prefix. */
  status: GarmentStatus;
  /** True only for "pass" rows: the garment may be offered as a choice. */
  offerable: boolean;
};

let cached: Map<string, GarmentRow> | undefined;

export function garmentStatusOf(offer: string): GarmentStatus {
  if (offer.startsWith("worn over a scrub top")) return "worn over a scrub top";
  if (offer.startsWith("fail")) return "fail";
  if (offer.startsWith("pass")) return "pass";
  return "fail";
}

export function garmentTable(): ReadonlyMap<string, GarmentRow> {
  if (cached !== undefined) return cached;
  const desc = describeTool(mpfbBakeStep.tool);
  const byFile = (desc.tables?.["GARMENTS_BY_FILE"] ?? {}) as Record<string, unknown>;
  const out = new Map<string, GarmentRow>();
  for (const [file, raw] of Object.entries(byFile)) {
    if (!Array.isArray(raw) || raw.length < 5) continue;
    const [library, slot, klass, plain, offer] = raw as [string, string, string, string, string];
    const status = garmentStatusOf(String(offer));
    const row: GarmentRow = {
      file,
      token: file.replace(/\.mhclo$/i, ""),
      library,
      slot: slot as GarmentRow["slot"],
      klass: klass as GarmentRow["klass"],
      plain,
      offer: String(offer),
      status,
      offerable: status === "pass",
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

/** True when the token's garment-table row is a "pass" (offerable) row. */
export function garmentOfferable(token: string): boolean {
  return garmentRowForToken(token)?.offerable === true;
}
