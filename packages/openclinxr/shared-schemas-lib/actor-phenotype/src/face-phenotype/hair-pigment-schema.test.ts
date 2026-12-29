/**
 * A26 S3: ActorPhenotypeSchema declares hair_pigment (principled-melanin-v1)
 * adjacent to hair_color; valid records pass, out-of-range/unknown fields fail.
 */
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";
import { ActorPhenotypeSchema } from "@shared-schemas-lib/actor-phenotype";

describe("ActorPhenotypeSchema hair_pigment (A26)", () => {
  it("accepts a valid melanin record with provenance and keeps hair_color", () => {
    expect(Value.Check(ActorPhenotypeSchema, {
      hair_color: "brown",
      hair_pigment: {
        model: "principled-melanin-v1",
        melanin: 0.65,
        melanin_redness: 0.35,
        selection_seed: "a26-test-2026-12-18",
        selection_note: "test choice (demonstration only)",
      },
    })).toBe(true);
    expect(Value.Check(ActorPhenotypeSchema, {
      hair_pigment: { model: "principled-melanin-v1", melanin: 0, melanin_redness: 1 },
    })).toBe(true);
  });

  it("rejects out-of-range melanin, wrong model and unknown fields", () => {
    expect(Value.Check(ActorPhenotypeSchema, {
      hair_pigment: { model: "principled-melanin-v1", melanin: 1.5, melanin_redness: 0.5 },
    })).toBe(false);
    expect(Value.Check(ActorPhenotypeSchema, {
      hair_pigment: { model: "other", melanin: 0.5, melanin_redness: 0.5 },
    })).toBe(false);
    expect(Value.Check(ActorPhenotypeSchema, {
      hair_pigment: { model: "principled-melanin-v1", melanin: 0.5, melanin_redness: 0.5, extra: 1 },
    })).toBe(false);
  });
});
