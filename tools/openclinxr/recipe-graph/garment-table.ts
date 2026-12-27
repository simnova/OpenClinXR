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
import { childGarmentMarkForToken } from "@openclinxr/shared-schemas";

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
  /**
   * CH1.R4/CH2 marking, read from the ONE marked list in
   * `@openclinxr/shared-schemas` (`CHILD_GARMENT_MARKS`): true only when
   * this garment was fitted NEW to child bodies (ages 6-17) through the
   * MakeClothes fit + refit and passed the same bind checks as its adult
   * row. Adult clothes scaled down are never marked.
   */
  childGarment: boolean;
  /** CH2: tested child age range for a marked garment (undefined unmarked). */
  childAgeMin?: number;
  childAgeMax?: number;
  /** CH2: verdict next to the adult row (measured, with the bodies used). */
  childVerdict?: string;
  /** Poses the row was tested in, parsed from the fifth field's
   * "Poses tested: ..." sentence (K4); undefined when the row states none. */
  posesTested?: string;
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
    const poses = /poses tested:\s*([^.]+)\./i.exec(String(offer))?.[1]?.trim();
    const mark = childGarmentMarkForToken(file);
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
      childGarment: mark !== undefined,
      ...(mark !== undefined
        ? { childAgeMin: mark.ageMin, childAgeMax: mark.ageMax, childVerdict: mark.verdict }
        : {}),
      ...(poses !== undefined && poses.length > 0 ? { posesTested: poses } : {}),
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

/**
 * CH2 range filter: offerable to a child of `ageYears` exactly when the
 * row passes, is child-marked, and the tested child range covers the age.
 * Adults never consult this (their choices are byte-identical to before).
 */
export function garmentChildOfferable(token: string, ageYears: number | undefined): boolean {
  const row = garmentRowForToken(token);
  if (row === undefined || !row.offerable || !row.childGarment) return false;
  if (ageYears === undefined) return false;
  return (
    row.childAgeMin !== undefined &&
    row.childAgeMax !== undefined &&
    ageYears >= row.childAgeMin &&
    ageYears <= row.childAgeMax
  );
}

/**
 * K4/K6 pose gate for the hospital gown (the ONE garment table row above
 * records why): the gown is tested lying only (K6 withdrew the K4
 * standing claim when the skirt became a lying hull) and fails seated
 * (leg through the skirt) and walking (torn hem), so it is offered only
 * when the patient LIES on a patient support. The support fact is the
 * case's existing authored placement (`actor.placement.supportSurface`,
 * schema in shared-schemas; the same supine set
 * `postureForSupportSurface` in asset-registry maps to "supine":
 * stretcher, bed, exam_table) -- no second room list is invented here.
 * K5: asset-registry's export ceiling (160) does not admit exporting
 * postureForSupportSurface for this consumer, so the set stays private
 * here and garment-table.test.ts pins it to postureForSupportSurface's
 * answer for every schema support surface.
 */
export const HOSPITAL_GOWN_TOKEN = "hospital_gown";

const SUPINE_SUPPORTS = new Set(["stretcher", "bed", "exam_table"]);

export function isHospitalGownToken(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const base = value.split("/").filter((part) => part.length > 0).at(-1) ?? value;
  return base.toLowerCase().replace(/\.mhclo$/i, "") === HOSPITAL_GOWN_TOKEN;
}

export type GownGateActor = {
  role?: unknown;
  placement?: unknown;
};

/** The plain refusal sentence for a gown ask that the pose gate refuses,
 * or null when the gown may be offered to this actor (patient lying on
 * a bed, stretcher or exam table). */
export function hospitalGownRefusal(actor: GownGateActor | undefined): string | null {
  const placement = actor?.placement !== null && typeof actor?.placement === "object"
    ? (actor.placement as { supportSurface?: unknown })
    : undefined;
  const support = placement?.supportSurface;
  const surface = typeof support === "string" ? support : undefined;
  if (actor?.role === "patient" && surface !== undefined && SUPINE_SUPPORTS.has(surface)) return null;
  if (surface === "chair") {
    return "The hospital gown is only offered when the patient lies on a bed, stretcher or exam table. This patient sits on a chair, so the gown is not offered; choose another top.";
  }
  if (actor?.role !== "patient") {
    return "The hospital gown is only offered for a patient lying on a bed, stretcher or exam table, so it is not offered here; choose another top.";
  }
  return "The hospital gown is only offered when the patient lies on a bed, stretcher or exam table. This patient is not lying on one (standing or walking), so the gown is not offered; choose another top.";
}

/** Offerable for this actor: the table row passes AND (for the gown)
 * the pose gate allows this actor. */
export function garmentOfferableForActor(token: string, actor: GownGateActor | undefined): boolean {
  if (!garmentOfferable(token)) return false;
  if (isHospitalGownToken(token)) return hospitalGownRefusal(actor) === null;
  return true;
}
