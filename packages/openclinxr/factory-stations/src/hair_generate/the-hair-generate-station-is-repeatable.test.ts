import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { factoryStationSchemas, productionStationIds } from "../catalog.js";
import { stationRunners } from "../station-runners.js";
import {
  HAIR_COLOURS,
  HAIR_STYLE_MENU,
  chooseHair,
  hairAudienceGroupFor,
  hairStylesOfferedTo,
  resolveHairColour,
  type HairStyleMenuEntry,
} from "./menu.js";
import { hairGenerateRunner, planHairGenerate, runHairGenerate } from "./run.js";

/**
 * S1: strand hair as a repeatable factory station (`hair_generate`).
 *
 * OBSERVABLE: before this station, strand-hair grooms were made by hand-running
 * hairbox/generate.py plus ship_strand_hair.py per actor, with no catalog
 * contract, no style menu, and no refusal at plan time for an unknown style,
 * a missing GLB, or an unsupported (Anny) rig.
 *
 * claimScope: catalog registration, the 13-style menu agreeing with the
 * generator's accepted set both ways (python resolve_recipe), plan-time
 * refusals, deterministic chooseHair distribution, and the child head-scale
 * mechanism in stage.py. Live builds through run() are exercised in the S1
 * proof builds, not here.
 * notEvidenceFor: that any rendered groom looks good; Quest; clinical claims.
 */

const REPO = path.join(import.meta.dirname, "../../../../..");
const NURSE_GLB = "apps/ui-xr/public/generated-humanoids/mpfb-clinical-nurse-adult.glb";
const CHILD_GLB = "apps/ui-xr/public/generated-humanoids/mpfb-peds-patient-child.glb";
const ANNY_CHILD_GLB = "apps/ui-xr/public/generated-humanoids/peds_patient_child.glb";

const VALID = {
  actorId: "nurse_a",
  glbPath: NURSE_GLB,
  styleId: "straight-long-side-part",
  colour: "dark brown",
  seed: 7,
  outDir: "/tmp/s1-hair-out",
};

/** The generator's accepted set, from the brief's enumeration of generate.py. */
const EXPECTED_MENU: Record<string, { kind: string; style?: string; cut?: string; tie?: string; length?: string }> = {
  "straight-shoulder-side-part": { kind: "straight", style: "side-part", length: "shoulder" },
  "straight-shoulder-centre-part": { kind: "straight", style: "center-part", length: "shoulder" },
  "straight-long-side-part": { kind: "straight", style: "side-part", length: "long" },
  "straight-long-centre-part": { kind: "straight", style: "center-part", length: "long" },
  "short-tapered-crop": { kind: "short", cut: "crop", length: "short" },
  "short-side-swept": { kind: "short", cut: "side-swept", length: "short" },
  "short-tight-coils": { kind: "short", cut: "coils", length: "short" },
  "ponytail-high": { kind: "gathered", style: "ponytail", tie: "high", length: "long" },
  "ponytail-mid": { kind: "gathered", style: "ponytail", tie: "mid", length: "long" },
  "ponytail-low": { kind: "gathered", style: "ponytail", tie: "low", length: "long" },
  "bun-high": { kind: "gathered", style: "bun", tie: "high", length: "long" },
  "bun-mid": { kind: "gathered", style: "bun", tie: "mid", length: "long" },
  "bun-low": { kind: "gathered", style: "bun", tie: "low", length: "long" },
};

function offeredTo(entry: HairStyleMenuEntry, group: string): boolean {
  const g = group as (typeof entry.offeredTo)[number];
  return entry.offeredTo.includes(g) && entry.notOffered?.[g] === undefined;
}

describe("hair_generate station (S1)", () => {
  it("(1) hair_generate is a production station with a validating schema", () => {
    expect(productionStationIds()).toContain("hair_generate");
    expect(factoryStationSchemas.hair_generate.stationId).toBe("hair_generate");
    expect(factoryStationSchemas.hair_generate["~standard"].validate(VALID)).toEqual({ value: VALID });
    const bad = factoryStationSchemas.hair_generate["~standard"].validate({ ...VALID, bogus: 1 });
    expect(bad.issues).toBeDefined();
    const json = factoryStationSchemas.hair_generate.jsonSchema.input({ target: "draft-2020-12" });
    for (const key of Object.keys(VALID)) expect(json.properties, key).toHaveProperty(key);
    expect(stationRunners.hair_generate).toBe(hairGenerateRunner);
    expect(hairGenerateRunner.stationId).toBe("hair_generate");
  });

  it("(2) the menu lists exactly the 13 styles the generator can make, fully described", () => {
    expect(HAIR_STYLE_MENU.map((e) => e.id).sort()).toEqual(Object.keys(EXPECTED_MENU).sort());
    for (const entry of HAIR_STYLE_MENU) {
      expect(entry.label.length, entry.id).toBeGreaterThan(0);
      expect(entry.description.length, entry.id).toBeGreaterThan(0);
      expect(["shoulder", "long", "short"], entry.id).toContain(entry.lengthClass);
      expect(entry.offeredTo.length, entry.id).toBeGreaterThan(0);
      const ages = new Set(entry.offeredTo.map((g) => (g.startsWith("adult") ? "adult" : "child")));
      expect(ages.size, entry.id).toBeGreaterThan(0);
      expect(typeof entry.physics, entry.id).toBe("boolean");
      if (entry.notOffered) {
        for (const [group, reason] of Object.entries(entry.notOffered)) {
          expect(reason.length, `${entry.id}:${group}`).toBeGreaterThan(0);
        }
      }
    }
    // physics agrees with the generator recipes: straight/gathered simulate, short is static.
    for (const entry of HAIR_STYLE_MENU) {
      const expectedKind = EXPECTED_MENU[entry.id]?.kind;
      expect(entry.physics, entry.id).toBe(expectedKind !== "short");
    }
  });

  it("(3) menu and generator accepted set agree both ways (python resolve_recipe)", () => {
    const script = [
      "import sys, json",
      "sys.path.insert(0, 'tools/openclinxr/asset-pipeline/hair/hairbox')",
      "sys.path.insert(0, 'tools/openclinxr/asset-pipeline/hair')",
      "sys.path.insert(0, 'tools/openclinxr/asset-pipeline/hair/strand-hair')",
      "import generate",
      "items = json.load(sys.stdin)",
      "out = []",
      "for it in items:",
      "    r = generate.resolve_recipe({'version':1,'avatar':'x.glb','description':it['description'],'seed':7,'color':'#3b2a1e'})",
      "    out.append({'id': it['id'], 'kind': r['kind'], 'style': r.get('style'), 'cut': r.get('cut'),",
      "                'tie': r.get('tie_height'), 'length': r.get('length') or r.get('axes',{}).get('length'), 'color': r.get('color')})",
      "print(json.dumps(out))",
    ].join("\n");
    const input = HAIR_STYLE_MENU.map((e) => ({ id: e.id, description: e.description }));
    const stdout = execFileSync("mise", ["exec", "--", "python3", "-c", script], {
      cwd: REPO,
      input: JSON.stringify(input),
      encoding: "utf8",
      timeout: 180_000,
    });
    const resolved = JSON.parse(stdout.trim().split("\n").pop() ?? "[]") as Array<Record<string, unknown>>;
    expect(resolved.map((r) => r["id"]).sort()).toEqual(Object.keys(EXPECTED_MENU).sort());
    const reversed = new Map<string, string>();
    for (const row of resolved) {
      const id = String(row["id"]);
      const want = EXPECTED_MENU[id];
      expect(want, id).toBeDefined();
      if (want === undefined) continue;
      expect(row["kind"], id).toBe(want.kind);
      if (want.style) expect(row["style"], id).toBe(want.style);
      if (want.cut) expect(row["cut"], id).toBe(want.cut);
      if (want.tie) expect(row["tie"], id).toBe(want.tie);
      if (want.length && want.kind !== "short") expect(row["length"], id).toBe(want.length);
      if (want.kind === "short") expect(row["length"], id).toBeNull();
      expect(row["color"], id).toBe("#3b2a1e");
      const key = `${row["kind"]}|${row["style"] ?? row["cut"] ?? ""}|${row["tie"] ?? ""}|${row["length"] ?? ""}`;
      expect(reversed.has(key), `duplicate resolved combo ${key}`).toBe(false);
      reversed.set(key, id);
    }
    // both ways: every expected generator combo is produced by exactly one menu entry.
    expect(reversed.size).toBe(13);
  }, 240_000);

  it("(4) plan() is a dry run naming description, colour hex and generator; refusals are plain", () => {
    const ok = planHairGenerate(VALID);
    expect(ok.issues).toBeUndefined();
    if (ok.issues !== undefined) return;
    expect(ok.plan["mode"]).toBe("dry-run");
    expect(ok.plan["stationId"]).toBe("hair_generate");
    expect(ok.plan["styleId"]).toBe("straight-long-side-part");
    expect(ok.plan["description"]).toContain("side part");
    // S1c: colourHex is the measured MATERIAL hex for the name; the name
    // colour target travels alongside as colourNameHex.
    expect(ok.plan["colourHex"]).toBe("#9d8572");
    expect(ok.plan["colourMaterialHex"]).toBe("#9d8572");
    expect(ok.plan["colourNameHex"]).toBe("#3b2a1e");
    expect(ok.plan["colourName"]).toBe("dark brown");
    expect(String(ok.plan["generatorScript"])).toContain("hairbox/generate.py");
    expect(ok.plan["install"]).toBe(false);

    // Custom #rrggbb stays a material colour exactly as given (documented in
    // menu.ts resolveHairColour): no name colour is invented for it.
    const hexPlan = planHairGenerate({ ...VALID, colour: "#8A6342" });
    expect(hexPlan.issues).toBeUndefined();
    if (hexPlan.issues === undefined) {
      expect(hexPlan.plan["colourHex"]).toBe("#8a6342");
      expect(hexPlan.plan["colourNameHex"]).toBeNull();
      expect(hexPlan.plan["colourName"]).toBeNull();
    }

    const unknownStyle = planHairGenerate({ ...VALID, styleId: "mohawk" });
    expect(unknownStyle.issues?.map((i) => i.message).join(" ")).toMatch(/unknown styleId/);
    // A choice outside the menu is refused in plain words, never replaced
    // silently by a near style (wrong case and empty id are outside too).
    for (const badStyle of ["Ponytail-Mid", "", "ponytail"]) {
      const refused = planHairGenerate({ ...VALID, styleId: badStyle });
      expect(refused.issues?.map((i) => i.message).join(" "), badStyle).toMatch(/unknown styleId/);
      expect(refused.issues, badStyle).toBeDefined();
    }

    const missingGlb = planHairGenerate({ ...VALID, glbPath: "apps/ui-xr/public/generated-humanoids/nope.glb" });
    expect(missingGlb.issues?.map((i) => i.message).join(" ")).toMatch(/missing GLB/);

    const badColour = planHairGenerate({ ...VALID, colour: "neon pink" });
    expect(badColour.issues?.map((i) => i.message).join(" ")).toMatch(/colour/);

    const badSeed = planHairGenerate({ ...VALID, seed: -3 });
    expect(badSeed.issues?.map((i) => i.message).join(" ")).toMatch(/seed/);
    const fracSeed = planHairGenerate({ ...VALID, seed: 1.5 });
    expect(fracSeed.issues?.map((i) => i.message).join(" ")).toMatch(/seed/);
  });

  it("(5) plan() refuses an Anny child GLB with the ship-code reason", () => {
    expect(existsSync(path.join(REPO, ANNY_CHILD_GLB))).toBe(true);
    const refused = planHairGenerate({ ...VALID, glbPath: ANNY_CHILD_GLB, styleId: "short-tapered-crop" });
    expect(refused.issues).toBeDefined();
    const messages = refused.issues?.map((i) => i.message).join(" ") ?? "";
    expect(messages).toMatch(/mpfb_skin/);
    expect(messages).toMatch(/anny_generated_pbr|unsupported/);
  });

  it("(6) plan() accepts the MPFB child GLB (children are supported, scaled at run)", () => {
    const ok = planHairGenerate({ ...VALID, glbPath: CHILD_GLB, styleId: "ponytail-mid" });
    expect(ok.issues).toBeUndefined();
  });

  it("(7) run() refuses a bad plan without spawning", async () => {
    await expect(runHairGenerate({ ...VALID, glbPath: "no/such.glb" })).rejects.toThrow(/missing GLB/);
    await expect(runHairGenerate({ ...VALID, styleId: "mohawk" })).rejects.toThrow(/unknown styleId/);
  });

  it("(8) colour resolution: names give name+material hexes, custom hex stays material, nothing guessed", () => {
    expect(resolveHairColour("dark brown")).toEqual({
      name: "dark brown",
      hex: "#9d8572",
      nameHex: "#3b2a1e",
      materialHex: "#9d8572",
    });
    expect(resolveHairColour("#3B2A1E")).toEqual({ name: null, hex: "#3b2a1e", nameHex: null, materialHex: "#3b2a1e" });
    expect(resolveHairColour("grey")).toEqual({ name: "grey", hex: "#f3f3f8", nameHex: "#8d8a86", materialHex: "#f3f3f8" });
    expect(resolveHairColour("neon pink")).toBeNull();
    expect(resolveHairColour("#fff")).toBeNull();
    // every playbook natural colour is offered
    for (const name of ["jet black", "black", "dark brown", "chestnut", "light brown", "brown", "auburn", "ginger", "red", "strawberry blonde", "platinum", "blonde", "silver", "grey", "gray", "white", "copper"]) {
      expect(HAIR_COLOURS.some((c) => c.name === name), name).toBe(true);
    }
  });

  it("(8b) S1c: case colour words resolve to table names; unknown words are refused in plain words", () => {
    // Words used in case definitions (packages/openclinxr/scenario-fixtures,
    // src + generated phenotype export): black, brown, dark_brown,
    // light_brown. Underscore/hyphen/case forms normalise to the table name.
    const caseWords: Record<string, string> = {
      black: "black",
      brown: "brown",
      dark_brown: "dark brown",
      "dark-brown": "dark brown",
      "Dark Brown": "dark brown",
      light_brown: "light brown",
      grey: "grey",
      gray: "gray",
      silver: "silver",
      white: "white",
      blonde: "blonde",
      ginger: "ginger",
    };
    for (const [word, name] of Object.entries(caseWords)) {
      const resolved = resolveHairColour(word);
      expect(resolved?.name, word).toBe(name);
      const entry = HAIR_COLOURS.find((c) => c.name === name);
      expect(resolved?.materialHex, word).toBe(entry?.materialHex);
      expect(resolved?.nameHex, word).toBe(entry?.nameHex);
    }
    // gray is an alias of grey: same hexes, distinct table name.
    expect(resolveHairColour("gray")?.materialHex).toBe(resolveHairColour("grey")?.materialHex);
    expect(resolveHairColour("gray")?.nameHex).toBe(resolveHairColour("grey")?.nameHex);
    // Unknown word: refused at plan time in plain words, never guessed.
    for (const bad of ["charcoal", "neon pink"]) {
      expect(resolveHairColour(bad), bad).toBeNull();
      const refused = planHairGenerate({ ...VALID, colour: bad });
      const messages = refused.issues?.map((i) => i.message).join(" ") ?? "";
      expect(messages, bad).toMatch(/unknown colour/);
      expect(messages, bad).toMatch(/HAIR_COLOURS/);
    }
    // A case word plans to the table name's material hex.
    const casePlan = planHairGenerate({ ...VALID, colour: "dark_brown" });
    expect(casePlan.issues).toBeUndefined();
    if (casePlan.issues === undefined) {
      expect(casePlan.plan["colourName"]).toBe("dark brown");
      expect(casePlan.plan["colourHex"]).toBe("#9d8572");
      expect(casePlan.plan["colourNameHex"]).toBe("#3b2a1e");
    }
  });

  it("(8c) S1c: every colour has valid name+material hexes; septuple order and trio distinctness hold in the table", () => {
    const luminance = (hex: string): number => {
      const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    for (const entry of HAIR_COLOURS) {
      expect(entry.nameHex, entry.name).toMatch(/^#[0-9a-f]{6}$/);
      expect(entry.materialHex, entry.name).toMatch(/^#[0-9a-f]{6}$/);
      expect(entry.hex, entry.name).toBe(entry.materialHex);
    }
    // Order kept (both hexes): white, platinum, blonde, light brown, brown,
    // dark brown, black — strictly decreasing luminance in the table itself.
    const septuple = ["white", "platinum", "blonde", "light brown", "brown", "dark brown", "black"];
    for (const field of ["nameHex", "materialHex"] as const) {
      const values = septuple.map((name) => luminance(HAIR_COLOURS.find((c) => c.name === name)?.[field] ?? "#000000"));
      for (let i = 0; i + 1 < values.length; i += 1) {
        expect(values[i] ?? 0, `${field} ${septuple[i]} > ${septuple[i + 1]}`).toBeGreaterThan(values[i + 1] ?? 0);
      }
    }
    // Black, dark brown and brown carry three different materials.
    const trio = ["black", "dark brown", "brown"].map((name) => HAIR_COLOURS.find((c) => c.name === name)?.materialHex);
    expect(new Set(trio).size).toBe(3);
    // chooseHair reports the same two hexes as the table entry it picked.
    for (let seed = 0; seed < 100; seed += 1) {
      const pick = chooseHair({ age: 30, sex: "female", seed });
      const entry = HAIR_COLOURS.find((c) => c.name === pick.colourName);
      expect(entry, `seed ${seed}`).toBeDefined();
      expect(pick.colourMaterialHex, `seed ${seed}`).toBe(entry?.materialHex);
      expect(pick.colourNameHex, `seed ${seed}`).toBe(entry?.nameHex);
      expect(pick.colourHex, `seed ${seed}`).toBe(entry?.materialHex);
    }
  });

  it("(9b) per-person menu: every group (incl. older person) is offered at least 7 styles", () => {
    expect(hairAudienceGroupFor(30, "female")).toBe("adult-female");
    expect(hairAudienceGroupFor(30, "male")).toBe("adult-male");
    expect(hairAudienceGroupFor(8, "female")).toBe("girl");
    expect(hairAudienceGroupFor(8, "male")).toBe("boy");
    // Older person: adult style menu for their sex (age moves colour only).
    expect(hairAudienceGroupFor(70, "female")).toBe("adult-female");
    expect(hairAudienceGroupFor(70, "male")).toBe("adult-male");
    for (const group of ["adult-female", "adult-male", "girl", "boy"] as const) {
      expect(hairStylesOfferedTo(group).length, group).toBeGreaterThanOrEqual(7);
    }
    // The S1 child-gathered failure was the station's erroneous scale-back,
    // fixed in S1b (test 13): mid/low ponytails and buns are offered to
    // children again. Only the high ponytail stays withheld (its tail fans
    // in the groom file on a child head; S1b captures, two seeds).
    for (const entry of HAIR_STYLE_MENU) {
      if (entry.id === "ponytail-high") {
        expect(entry.notOffered?.girl, entry.id).toMatch(/high ponytail/i);
        expect(Object.keys(entry.notOffered ?? {})).toEqual(["girl"]);
      } else {
        expect(entry.notOffered, entry.id).toBeUndefined();
      }
    }
    expect(hairStylesOfferedTo("girl").length).toBe(10);
    expect(hairStylesOfferedTo("boy").length).toBe(9);
    // Default choice by seed never leaves the person's menu.
    for (const [age, sex] of [[30, "female"], [30, "male"], [8, "female"], [8, "male"], [70, "female"], [70, "male"]] as const) {
      const offered = new Set(hairStylesOfferedTo(hairAudienceGroupFor(age, sex)).map((e) => e.id));
      for (let seed = 0; seed < 200; seed += 1) {
        expect(offered.has(chooseHair({ age, sex, seed }).styleId), `${age}/${sex}/${seed}`).toBe(true);
      }
    }
  });

  it("(9) chooseHair is deterministic and records the seed", () => {
    const a = chooseHair({ age: 30, sex: "female", seed: 42 });
    const b = chooseHair({ age: 30, sex: "female", seed: 42 });
    expect(a).toEqual(b);
    expect(a.seed).toBe(42);
    expect(HAIR_STYLE_MENU.some((e) => e.id === a.styleId)).toBe(true);
    expect(a.colourHex).toMatch(/^#[0-9a-f]{6}$/);
    expect(() => chooseHair({ age: 30, sex: "female", seed: -1 })).toThrow(/seed/);
  });

  it("(10) chooseHair counts over 400 seeds: every offered style appears, none above 35%", () => {
    const groups = [
      { label: "woman 30", age: 30, sex: "female" as const, group: "adult-female" },
      { label: "man 30", age: 30, sex: "male" as const, group: "adult-male" },
      { label: "woman 70", age: 70, sex: "female" as const, group: "adult-female" },
      { label: "man 70", age: 70, sex: "male" as const, group: "adult-male" },
      { label: "girl 8", age: 8, sex: "female" as const, group: "girl" },
      { label: "boy 8", age: 8, sex: "male" as const, group: "boy" },
    ];
    const greyFamily = new Set(["grey", "gray", "silver", "white"]);
    for (const g of groups) {
      const counts = new Map<string, number>();
      let greyCount = 0;
      for (let seed = 0; seed < 400; seed += 1) {
        const pick = chooseHair({ age: g.age, sex: g.sex, seed });
        counts.set(pick.styleId, (counts.get(pick.styleId) ?? 0) + 1);
        if (greyFamily.has(pick.colourName)) greyCount += 1;
        if (g.age < 18) expect(greyFamily.has(pick.colourName), `${g.label} seed ${seed}`).toBe(false);
      }
      const offered = HAIR_STYLE_MENU.filter((e) => offeredTo(e, g.group)).map((e) => e.id);
      for (const id of offered) {
        expect(counts.get(id) ?? 0, `${g.label} offered style ${id} never chosen`).toBeGreaterThan(0);
        expect((counts.get(id) ?? 0) / 400, `${g.label} style ${id} above 35%`).toBeLessThanOrEqual(0.35);
      }
      for (const id of counts.keys()) expect(offered, `${g.label} chose unoffered ${id}`).toContain(id);
      if (g.age === 70) expect(greyCount, `${g.label} grey-family picks`).toBeGreaterThan(0);
    }
  });

  it("(11) stage.py scales a child GLB (head radii grow by the measured factor) and leaves adults alone", () => {
    const stage = path.join(import.meta.dirname, "stage.py");
    expect(existsSync(stage)).toBe(true);
    const work = mkdtempSync(path.join(tmpdir(), `s1-hair-stage-${process.pid}-`));
    try {
      const run = (glb: string, extra: string[] = []) =>
        JSON.parse(
          execFileSync("mise", ["exec", "--", "python3", stage, "prepare", "--glb", path.join(REPO, glb), "--work", work, ...extra], {
            cwd: REPO,
            encoding: "utf8",
            timeout: 300_000,
          }).trim().split("\n").pop() ?? "{}",
        ) as Record<string, unknown>;
      const child = run(CHILD_GLB);
      expect(child["applied"]).toBe(true);
      const scaleUp = Number(child["scaleUp"]);
      expect(Number(child["measuredScaleUp"])).toBe(scaleUp);
      expect(Number(child["generateScaleUp"])).toBe(scaleUp);
      expect(scaleUp).toBeGreaterThan(1.05);
      const before = child["radii"] as number[];
      const after = child["scaledRadii"] as number[];
      for (let i = 0; i < 3; i += 1) {
        const ratio = Number(after[i]) / Number(before[i]);
        expect(ratio, `radii[${i}] ratio`).toBeGreaterThan(scaleUp * 0.98);
        expect(ratio, `radii[${i}] ratio`).toBeLessThan(scaleUp * 1.02);
      }
      const adult = run(NURSE_GLB);
      expect(adult["applied"]).toBe(false);
      expect(Number(adult["generateScaleUp"])).toBe(1);
      expect(adult["avatarForGenerate"]).toBe(path.join(REPO, NURSE_GLB));
      // Gathered styles: generate on the original GLB (the Blender path refuses
      // a scaled copy, measured in S1 proof builds). The generation scale is
      // therefore 1 — finish must NOT scale the groom back (S1b: scaling a
      // groom-only build by 1/measuredScaleUp buried child roots ~7 mm
      // inside the skin and rendered front/side bald).
      const groomOnly = run(CHILD_GLB, ["--groom-only"]);
      expect(groomOnly["applied"]).toBe(false);
      expect(groomOnly["groomScaleOnly"]).toBe(true);
      expect(Number(groomOnly["scaleUp"])).toBeGreaterThan(1.05);
      expect(Number(groomOnly["measuredScaleUp"])).toBeGreaterThan(1.05);
      expect(Number(groomOnly["generateScaleUp"])).toBe(1);
      expect(groomOnly["avatarForGenerate"]).toBe(path.join(REPO, CHILD_GLB));
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 600_000);
});

describe("stage.py cxrhair rescale (S1)", () => {
  it("(12) scales metre fields and leaves LOD dynamics untouched", () => {
    const stageDir = import.meta.dirname;
    const script = [
      "import sys, struct, types",
      "sys.path.insert(0, sys.argv[1])",
      "sys.path.insert(0, sys.argv[2])",
      "import numpy as np, bake_hair, stage",
      "guides = np.array([[[0.0,0.1,0.0],[0.01,0.0,0.0],[0.02,-0.1,0.0]],[[0.05,0.1,0.0],[0.06,0.0,0.0],[0.07,-0.1,0.0]]])",
      "children = [(0, 1, 0, 0.5, 0.25, 7, 0.0)]",
      "lods = [(0, 1, 9, 1.0, 0.6, 4.0), (0, 1, 6, 2.0, float('inf'), 2.0)]",
      "sk = types.SimpleNamespace(c=np.zeros(3), r=np.array([0.08, 0.1, 0.09]))",
      "bh_path = sys.argv[3]",
      "bake_hair.write_cxrhair(bh_path, guides, children, lods, 0.0002, 0.3, 0.1, 0.0012, skull=(sk, np.zeros(16), 0.9))",
      "data = open(bh_path, 'rb').read()",
      "out = stage.scale_cxrhair_bytes(data, 0.5)",
      "hdr = struct.unpack_from('<4s5I10f', out, 0)",
      "lod0 = struct.unpack_from('<3I3f', out, 64 + 2*3*4*4 + 1*24)",
      "lod1 = struct.unpack_from('<3I3f', out, 64 + 2*3*4*4 + 1*24 + 24)",
      "skul = struct.unpack_from('<4s6f', out, 64 + 2*3*4*4 + 1*24 + 2*24)",
      "g0 = struct.unpack_from('<4f', out, 64)",
      "import json; print(json.dumps({'base_width': hdr[6], 'frizz': hdr[9], 'lod0': list(lod0), 'lod1dist': ('inf' if lod1[4] != lod1[4] or abs(lod1[4]) == float('inf') else lod1[4]), 'lod1dyn': lod1[5], 'skul_r': list(skul[4:7]), 'g0': list(g0)}))",
    ].join("\n");
    const work = mkdtempSync(path.join(tmpdir(), `s1-hair-rescale-${process.pid}-`));
    try {
      const stdout = execFileSync(
        "mise",
        ["exec", "--", "python3", "-c", script, stageDir, path.join(REPO, "tools/openclinxr/asset-pipeline/hair/hairbox"), path.join(work, "tiny.cxrhair")],
        { cwd: REPO, encoding: "utf8", timeout: 180_000 },
      );
      const got = JSON.parse(stdout.trim().split("\n").pop() ?? "{}") as {
        base_width: number;
        frizz: number;
        lod0: number[];
        lod1dist: number | string;
        lod1dyn: number;
        skul_r: number[];
        g0: number[];
      };
      expect(got["base_width"]).toBeCloseTo(0.0001, 10);
      expect(got["frizz"]).toBeCloseTo(0.0006, 10);
      expect(got["lod0"][4]).toBeCloseTo(0.3, 6); // switch distance halved
      expect(got["lod0"][5]).toBe(4.0); // dynamics untouched
      expect(got["lod1dyn"]).toBe(2.0);
      expect(got["lod1dist"]).toBe("inf"); // unbounded distance stays unbounded
      expect(got["skul_r"][0]).toBeCloseTo(0.04, 6);
      expect(got["g0"][0]).toBe(0);
      expect(got["g0"][1]).toBeCloseTo(0.05, 6);
      expect(got["g0"][3]).toBe(0); // free parameter untouched
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 240_000);
});

describe("stage.py finish generation scale (S1b)", () => {
  it("(13) finish at generation scale 1 leaves groom bytes untouched (gathered child regression)", () => {
    const stageDir = import.meta.dirname;
    const script = [
      "import sys, json, os, shutil, hashlib, types",
      "sys.path.insert(0, sys.argv[1])",
      "sys.path.insert(0, sys.argv[2])",
      "import numpy as np, bake_hair, stage",
      "work = sys.argv[4]",
      "guides = np.array([[[0.0,0.1,0.0],[0.01,0.0,0.0],[0.02,-0.1,0.0]],[[0.05,0.1,0.0],[0.06,0.0,0.0],[0.07,-0.1,0.0]]])",
      "children = [(0, 1, 0, 0.5, 0.25, 7, 0.0)]",
      "lods = [(0, 1, 9, 1.0, 0.6, 4.0)]",
      "sk = types.SimpleNamespace(c=np.zeros(3), r=np.array([0.08, 0.1, 0.09]))",
      "os.makedirs(work, exist_ok=True)",
      "src = os.path.join(work, 'tiny.cxrhair')",
      "bake_hair.write_cxrhair(src, guides, children, lods, 0.0002, 0.3, 0.1, 0.0012, skull=(sk, np.zeros(16), 0.9))",
      "orig_bytes = open(src,'rb').read()",
      "class A: pass",
      "def run_finish(label, gen_scale):",
      "    out = os.path.join(work, label); os.makedirs(out, exist_ok=True)",
      "    open(os.path.join(out,'hair.cxrhair'),'wb').write(orig_bytes)",
      "    json.dump({'seed': 7}, open(os.path.join(out,'manifest.json'),'w'))",
      "    a = A(); a.out=out; a.glb=sys.argv[3]; a.scale_up=gen_scale; a.measured_scale_up=1.104448914747179; a.colour='#a04a22'; a.install='false'; a.style_id='ponytail-mid'",
      "    r = stage.finish(a)",
      "    after = open(os.path.join(out,'hair.cxrhair'),'rb').read()",
      "    man = json.load(open(os.path.join(out,'manifest.json')))",
      "    idx = json.load(open(os.path.join(out,'strand-hair.json')))",
      "    return {'sha_before': hashlib.sha256(orig_bytes).hexdigest(), 'sha_after': hashlib.sha256(after).hexdigest(), 'applied': r['headScalingApplied'], 'gen': r['generationScaleUp'], 'measured': r['measuredScaleUp'], 'station': man['station'], 'entry_colour': list(idx.values())[0]['color']}",
      "print(json.dumps({'unit': run_finish('unit', 1.0), 'scaled': run_finish('scaled', 1.104448914747179)}))",
    ].join("\n");
    const work = mkdtempSync(path.join(tmpdir(), `s1b-hair-finish-${process.pid}-`));
    try {
      const stdout = execFileSync(
        "mise",
        ["exec", "--", "python3", "-c", script, stageDir, path.join(REPO, "tools/openclinxr/asset-pipeline/hair/hairbox"), path.join(REPO, CHILD_GLB), work],
        { cwd: REPO, encoding: "utf8", timeout: 300_000 },
      );
      const got = JSON.parse(stdout.trim().split("\n").pop() ?? "{}") as {
        unit: Record<string, unknown>;
        scaled: Record<string, unknown>;
      };
      // Generation scale 1 (gathered child on the original GLB): bytes untouched.
      expect(got.unit["sha_after"]).toBe(got.unit["sha_before"]);
      expect(got.unit["applied"]).toBe(false);
      expect(got.unit["gen"]).toBe(1);
      expect(Number(got.unit["measured"])).toBeGreaterThan(1.05);
      // A scaled-copy build at the measured ratio IS scaled back.
      expect(got.scaled["sha_after"]).not.toBe(got.scaled["sha_before"]);
      expect(got.scaled["applied"]).toBe(true);
      // Station output carries the requested colour in its index entry.
      expect(got.unit["entry_colour"]).toBe("#a04a22");
      expect(got.scaled["entry_colour"]).toBe("#a04a22");
      const station = got.unit["station"] as Record<string, unknown>;
      expect(station["colourHex"]).toBe("#a04a22");
      expect(station["generationScaleUp"]).toBe(1);
      expect(Number(station["headScaleUp"])).toBeGreaterThan(1.05);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 300_000);
});

// NOT TESTED: live run() builds (proof builds in S1/S1b RESULT); rendered look; Quest.
