import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { factoryStationSchemas, productionStationIds } from "../catalog.js";
import { stationRunners } from "../station-runners.js";
import { browHexFor, hairMaterialHexFor } from "./hair-colours-drawn.js";
import {
  HAIR_COLOURS,
  HAIR_LABELS,
  HAIR_STYLE_MENU,
  chooseHair,
  hairAudienceGroupFor,
  hairStylesOfferedTo,
  resolveHairColour,
} from "./menu.js";
import { hairGenerateRunner, planHairGenerate, runHairGenerate } from "./run.js";

/** The repo Python through mise; CI has no mise and puts the right python3 on PATH. */
const PYTHON: readonly [string, ...string[]] =
  spawnSync("mise", ["--version"]).error === undefined ? ["mise", "exec", "--", "python3"] : ["python3"];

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

const CHILD_PONYTAIL_HIGH_REASON =
  "S1b native captures on the MPFB child body: high ponytail tail fans out in the groom itself " +
  "(tip spread ~2x an adult high ponytail, wispy strands over the chest) — not offered to children; " +
  "mid/low ponytails and buns cover like adults after the station generation-scale fix";

type HairStyleMenuEntry = (typeof HAIR_STYLE_MENU)[number];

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
    const stdout = execFileSync(PYTHON[0], [...PYTHON.slice(1), "-c", script], {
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
    expect(ok.plan["browHex"]).toMatch(/^#[0-9a-f]{6}$/);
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

  it("(4b) S1d: plan() refuses a menu-withheld style when age is given, with the menu's plain reason; without age only head size (run) decides", () => {
    const CHILD_PONY = { ...VALID, glbPath: CHILD_GLB, styleId: "ponytail-high" };
    // Age given (child): refused with the menu's exact plain reason.
    for (const extra of [{ age: 8, sex: "female" }, { age: 8 }, { age: 17, sex: "male" }, { age: 8, sex: "male" }] as const) {
      const refused = planHairGenerate({ ...CHILD_PONY, ...extra });
      const messages = refused.issues?.map((i) => i.message).join(" ") ?? "";
      expect(messages, JSON.stringify(extra)).toContain(CHILD_PONYTAIL_HIGH_REASON);
    }
    // No age: no age-based refusal at plan time (head size decides at run).
    expect(planHairGenerate(CHILD_PONY).issues).toBeUndefined();
    expect(planHairGenerate({ ...CHILD_PONY, sex: "female" }).issues).toBeUndefined();
    // Adults are not refused this style; ages 18+ pass, mid ponytail child passes.
    expect(planHairGenerate({ ...CHILD_PONY, age: 30, sex: "female" }).issues).toBeUndefined();
    expect(planHairGenerate({ ...CHILD_PONY, age: 18 }).issues).toBeUndefined();
    expect(planHairGenerate({ ...VALID, glbPath: CHILD_GLB, styleId: "ponytail-mid", age: 8, sex: "female" }).issues).toBeUndefined();
    expect(planHairGenerate({ ...VALID, glbPath: CHILD_GLB, styleId: "bun-high", age: 8, sex: "male" }).issues).toBeUndefined();
    // Age/sex are station input fields; bad values are refused in plain words.
    const withAge = factoryStationSchemas.hair_generate["~standard"].validate({ ...VALID, age: 8, sex: "female" });
    expect(withAge.issues).toBeUndefined();
    const json = factoryStationSchemas.hair_generate.jsonSchema.input({ target: "draft-2020-12" });
    expect(json.properties).toHaveProperty("age");
    expect(json.properties).toHaveProperty("sex");
    expect(factoryStationSchemas.hair_generate["~standard"].validate({ ...VALID, sex: "other" }).issues).toBeDefined();
    expect(planHairGenerate({ ...VALID, age: -1 }).issues?.map((i) => i.message).join(" ")).toMatch(/age/);
    // run() refuses the same withheld plan without spawning.
    return expect(runHairGenerate({ ...CHILD_PONY, age: 8, sex: "female" })).rejects.toThrow(/high ponytail tail fans/);
  });

  it("(4c) S1d: bun-high is offered to boys", () => {
    const entry = HAIR_STYLE_MENU.find((e) => e.id === "bun-high");
    expect(entry?.offeredTo).toContain("boy");
    expect(entry?.notOffered?.boy).toBeUndefined();
    expect(hairStylesOfferedTo("boy").map((e) => e.id)).toContain("bun-high");
  });

  it("(4d) S1d: one plain-words label table for styles and colours, exported from the package for the recipe graph", () => {
    // The single table: derived from the menu entries (no second table).
    // G1: it publishes from ./hair-menu only (see factory-stations index).
    expect(HAIR_LABELS.styles.map((s) => s.id)).toEqual(HAIR_STYLE_MENU.map((e) => e.id));
    expect(HAIR_LABELS.styles.map((s) => s.label)).toEqual(HAIR_STYLE_MENU.map((e) => e.label));
    expect(HAIR_LABELS.colours.map((c) => c.name)).toEqual(HAIR_COLOURS.map((c) => c.name));
    expect(HAIR_LABELS.colours.map((c) => c.label)).toEqual(HAIR_COLOURS.map((c) => c.label));
    // Plain words for the admin list (brief examples verbatim).
    expect(HAIR_LABELS.styles.find((s) => s.id === "straight-shoulder-centre-part")?.label).toBe("Shoulder length, centre part");
    expect(HAIR_LABELS.colours.find((c) => c.name === "light brown")?.label).toBe("Light brown");
    for (const s of HAIR_LABELS.styles) expect(s.label, s.id).toMatch(/^[A-Z]/);
    for (const c of HAIR_LABELS.colours) expect(c.label, c.name).toMatch(/^[A-Z]/);
    // Plan carries the plain labels.
    const ok = planHairGenerate({ ...VALID, colour: "dark brown" });
    expect(ok.issues).toBeUndefined();
    if (ok.issues === undefined) {
      expect(ok.plan["label"]).toBe("Long, side part");
      expect(ok.plan["colourLabel"]).toBe("Dark brown");
    }
  });

  it("(4e) S1d: hair-station CLI passes --age/--sex through (--plan refusal with the menu reason)", () => {
    const cli = path.join(REPO, "tools/openclinxr/asset-pipeline/hair/hair-station-cli.ts");
    const base = [
      "--actor-id", "child_a", "--glb", CHILD_GLB, "--style-id", "ponytail-high",
      "--colour", "dark brown", "--seed", "7", "--out", "/tmp/s1d-hair-out", "--plan",
    ];
    const refused = spawnSync("pnpm", ["exec", "tsx", cli, ...base, "--age", "8", "--sex", "female"], {
      cwd: REPO, encoding: "utf8", timeout: 180_000,
    });
    expect(refused.status, refused.stderr).toBe(2);
    expect(refused.stdout).toContain(CHILD_PONYTAIL_HIGH_REASON);
    const ok = spawnSync("pnpm", ["exec", "tsx", cli, ...base], { cwd: REPO, encoding: "utf8", timeout: 180_000 });
    expect(ok.status, ok.stderr).toBe(0);
    const planned = JSON.parse(ok.stdout.trim()) as { plan?: Record<string, unknown> };
    expect(planned.plan?.["age"]).toBeNull();
  }, 400_000);

  it("(4f) CH4: grey-family colours are withheld from children at plan time; the high ponytail is refused on a child-sized head at run", () => {
    const CHILD = { ...VALID, glbPath: CHILD_GLB };
    for (const grey of ["grey", "gray", "silver", "white"]) {
      for (const extra of [{ age: 8, sex: "female" }, { age: 17 }, { age: 6, sex: "male" }] as const) {
        const refused = planHairGenerate({ ...CHILD, colour: grey, ...extra });
        const messages = refused.issues?.map((i) => i.message).join(" ") ?? "";
        expect(messages, `${grey} ${JSON.stringify(extra)}`).toMatch(/not offered to a child/);
      }
      // Adults keep grey; without age the head size at run decides styles, not colours.
      expect(planHairGenerate({ ...CHILD, colour: grey, age: 30 }).issues, `${grey} adult`).toBeUndefined();
      expect(planHairGenerate({ ...CHILD, colour: grey }).issues, `${grey} no-age`).toBeUndefined();
    }
    // A custom material hex is not a named grey and stays allowed for a child.
    expect(planHairGenerate({ ...CHILD, colour: "#8d8a86", age: 8 }).issues).toBeUndefined();
    // Natural colours and offered styles still plan for children.
    expect(planHairGenerate({ ...CHILD, colour: "light_brown", age: 8, sex: "female" }).issues).toBeUndefined();

    // Run-time head-size refusal: stage.py prepare on the MPFB child GLB with
    // the high ponytail refuses in plain words; the adult nurse head passes.
    const stage = path.join(import.meta.dirname, "stage.py");
    const work = mkdtempSync(path.join(tmpdir(), `ch4-hair-stage-${process.pid}-`));
    try {
      const childRun = spawnSync(
        PYTHON[0],
        [...PYTHON.slice(1), stage, "prepare", "--glb", path.join(REPO, CHILD_GLB), "--work", work, "--groom-only", "--style-id", "ponytail-high"],
        { cwd: REPO, encoding: "utf8", timeout: 300_000 },
      );
      expect(childRun.status, childRun.stderr).not.toBe(0);
      expect(childRun.stderr + childRun.stdout).toMatch(/high ponytail is not offered to a child-sized head/);
      const adultRun = spawnSync(
        PYTHON[0],
        [...PYTHON.slice(1), stage, "prepare", "--glb", path.join(REPO, NURSE_GLB), "--work", work, "--groom-only", "--style-id", "ponytail-high"],
        { cwd: REPO, encoding: "utf8", timeout: 300_000 },
      );
      expect(adultRun.status, adultRun.stderr).toBe(0);
      const adultJson = JSON.parse(adultRun.stdout.trim().split("\n").pop() ?? "{}") as Record<string, unknown>;
      expect(Number(adultJson["measuredScaleUp"])).toBeLessThanOrEqual(1.05);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 600_000);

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
      label: "Dark brown",
      hex: "#9d8572",
      nameHex: "#3b2a1e",
      materialHex: "#9d8572",
    });
    expect(resolveHairColour("#3B2A1E")).toEqual({ name: null, label: null, hex: "#3b2a1e", nameHex: null, materialHex: "#3b2a1e" });
    expect(resolveHairColour("grey")).toEqual({ name: "grey", label: "Grey", hex: "#dadfe2", nameHex: "#8d8a86", materialHex: "#dadfe2" });
    expect(resolveHairColour("neon pink")).toBeNull();
    // Eyebrows: the name colour a shade darker, never the paler material colour.
    const brow = (colour: string) => browHexFor(resolveHairColour(colour) as NonNullable<ReturnType<typeof resolveHairColour>>);
    const light = (hex: string) => (hex.slice(1).match(/../g) ?? []).reduce((sum, pair) => sum + Number.parseInt(pair, 16), 0);
    for (const c of HAIR_COLOURS) expect(light(brow(c.name)), c.name).toBeLessThan(light(c.nameHex));
    expect(light(brow("blonde"))).toBeGreaterThan(light(brow("brown")));
    expect(light(brow("brown"))).toBeGreaterThan(light(brow("black")));
    expect(brow("#9d8572")).toMatch(/^#[0-9a-f]{6}$/);
    // Short hair is drawn darker, never paler; long hair and a custom hex keep their material.
    for (const c of HAIR_COLOURS) {
      const colour = resolveHairColour(c.name) as NonNullable<ReturnType<typeof resolveHairColour>>;
      expect(light(hairMaterialHexFor(colour, "short")), c.name).toBeLessThanOrEqual(light(c.materialHex));
      expect(hairMaterialHexFor(colour, "long"), c.name).toBe(c.materialHex);
    }
    const custom = resolveHairColour("#9d8572") as NonNullable<ReturnType<typeof resolveHairColour>>;
    expect(hairMaterialHexFor(custom, "short")).toBe("#9d8572");
    const crop = (colour: string) => hairMaterialHexFor(resolveHairColour(colour) as NonNullable<ReturnType<typeof resolveHairColour>>, "short");
    expect(light(crop("black"))).toBeLessThan(light("#404040"));
    expect(light(crop("dark brown"))).toBeGreaterThan(light(crop("black")));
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

  it("(8d) S1d: predicted rendered hue/chroma rule — hue within 8 deg for coloured names, grey-family chroma under 4, blue channel not clamped toward zero", () => {
    // Predicted rendered lit hair = per-channel interpolation of the S1c
    // measured grey-ramp curve (front+profile lit30 means on the pedparent
    // straight groom, store cleanup-2026-12-19/s1c/probes-measured.json),
    // the same forward model as s1c/work/fit.py. Actual captures are the
    // S1d proof; this pins the table so a hue-breaking material cannot land.
    const GREY_IN = [0, 64, 96, 128, 160, 184, 208, 232, 255];
    const CURVE = [
      [0.73, 9.16, 23.78, 42.01, 62.89, 79.59, 96.55, 113.2, 128.44],
      [0.86, 8.2, 21.67, 38.74, 58.4, 74.25, 90.52, 106.67, 121.64],
      [0.86, 7.35, 19.83, 35.93, 54.55, 69.68, 85.32, 101.02, 115.71],
    ];
    const rgbOf = (hex: string): number[] => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
    const interp = (input: number, channel: number): number => {
      const ys = CURVE[channel] as number[];
      if (input <= (GREY_IN[0] as number)) return ys[0] as number;
      for (let i = 0; i + 1 < GREY_IN.length; i += 1) {
        const x0 = GREY_IN[i] as number;
        const x1 = GREY_IN[i + 1] as number;
        if (input <= x1) {
          const t = (input - x0) / (x1 - x0);
          return (ys[i] as number) * (1 - t) + (ys[i + 1] as number) * t;
        }
      }
      return ys[ys.length - 1] as number;
    };
    const predictLit = (materialHex: string): number[] => {
      const mat = rgbOf(materialHex);
      return [0, 1, 2].map((c) => interp(mat[c] as number, c));
    };
    const rgbToLab = (rgb: readonly number[]): number[] => {
      const lin = rgb.map((v) => {
        const x = v / 255;
        return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      });
      const xyz = [
        (lin[0] as number) * 0.4124564 + (lin[1] as number) * 0.3575761 + (lin[2] as number) * 0.1804375,
        (lin[0] as number) * 0.2126729 + (lin[1] as number) * 0.7151522 + (lin[2] as number) * 0.072175,
        (lin[0] as number) * 0.0193339 + (lin[1] as number) * 0.119192 + (lin[2] as number) * 0.9503041,
      ];
      const white = [0.95047, 1.0, 1.08883];
      const f = xyz.map((v, i) => {
        const t = v / (white[i] as number);
        return t > 0.008856 ? t ** (1 / 3) : 7.787 * t + 16 / 116;
      });
      return [116 * (f[1] as number) - 16, 500 * ((f[0] as number) - (f[1] as number)), 200 * ((f[1] as number) - (f[2] as number))];
    };
    const hueDeg = (lab: readonly number[]): number => ((Math.atan2(lab[2] as number, lab[1] as number) * 180) / Math.PI + 360) % 360;
    const chroma = (lab: readonly number[]): number => Math.hypot(lab[1] as number, lab[2] as number);
    const predicted = new Map<string, { rgb: number[]; lab: number[] }>();
    for (const entry of HAIR_COLOURS) {
      const rgb = predictLit(entry.materialHex);
      predicted.set(entry.name, { rgb, lab: rgbToLab(rgb) });
      const nameLab = rgbToLab(rgbOf(entry.nameHex));
      const pred = predicted.get(entry.name) as { rgb: number[]; lab: number[] };
      if (entry.greyFamily) {
        expect(chroma(pred.lab), `${entry.name} predicted chroma`).toBeLessThan(4);
      } else {
        // Coloured names: meaningful hue needs name chroma >= 5 (jet black /
        // black are near-neutral, C<3: their hue angle is noise, as in S1c).
        if (chroma(nameLab) >= 5) {
          const dh = Math.abs(((hueDeg(pred.lab) - hueDeg(nameLab) + 180) % 360) - 180);
          expect(dh, `${entry.name} predicted hue diff ${dh.toFixed(1)}deg (pred ${hueDeg(pred.lab).toFixed(1)} vs name ${hueDeg(nameLab).toFixed(1)})`).toBeLessThanOrEqual(8);
        }
        // Blue channel must not be clamped toward zero: rendered blue at
        // least 40% of the name colour's blue (lower chroma instead of
        // driving blue to ~0 to chase brightness).
        const nameB = (rgbOf(entry.nameHex)[2] as number);
        if (nameB >= 20) {
          expect(pred.rgb[2] as number, `${entry.name} predicted blue ${Math.round(pred.rgb[2] as number)} vs name blue ${nameB}`).toBeGreaterThanOrEqual(0.4 * nameB);
        }
      }
    }
    // Rendered septuple L order still strictly decreasing (S1c order).
    const septuple = ["white", "platinum", "blonde", "light brown", "brown", "dark brown", "black"];
    const septL = septuple.map((n) => (predicted.get(n)?.lab[0] as number));
    for (let i = 0; i + 1 < septL.length; i += 1) {
      expect(septL[i] as number, `predicted L ${septuple[i]} > ${septuple[i + 1]}`).toBeGreaterThan(septL[i + 1] as number);
    }
    // Pairwise predicted Lab distance >= 3 for non-alias names (gray = grey alias excluded).
    const names = HAIR_COLOURS.filter((c) => c.name !== "gray").map((c) => c.name);
    for (let i = 0; i < names.length; i += 1) {
      for (let j = i + 1; j < names.length; j += 1) {
        const a = predicted.get(names[i] as string)?.lab as number[];
        const b = predicted.get(names[j] as string)?.lab as number[];
        const dist = Math.hypot((a[0] as number) - (b[0] as number), (a[1] as number) - (b[1] as number), (a[2] as number) - (b[2] as number));
        expect(dist, `predicted Lab ${names[i]} vs ${names[j]}`).toBeGreaterThanOrEqual(3);
      }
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
        expect(entry.notOffered?.boy, entry.id).toMatch(/high ponytail/i);
        expect(Object.keys(entry.notOffered ?? {})).toEqual(["girl", "boy"]);
      } else {
        expect(entry.notOffered, entry.id).toBeUndefined();
      }
    }
    expect(hairStylesOfferedTo("girl").length).toBe(10);
    // S1d: bun-high is offered to boys (was adult man's minus bun-high with
    // no reason recorded; child buns cover like adults per S1b captures).
    expect(hairStylesOfferedTo("boy").length).toBe(10);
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
          execFileSync(PYTHON[0], [...PYTHON.slice(1), stage, "prepare", "--glb", path.join(REPO, glb), "--work", work, ...extra], {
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
        PYTHON[0],
        [...PYTHON.slice(1), "-c", script, stageDir, path.join(REPO, "tools/openclinxr/asset-pipeline/hair/hairbox"), path.join(work, "tiny.cxrhair")],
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
        PYTHON[0],
        [...PYTHON.slice(1), "-c", script, stageDir, path.join(REPO, "tools/openclinxr/asset-pipeline/hair/hairbox"), path.join(REPO, CHILD_GLB), work],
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
