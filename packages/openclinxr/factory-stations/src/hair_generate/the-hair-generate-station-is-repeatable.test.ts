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
  return entry.offeredTo.includes(group as (typeof entry.offeredTo)[number]);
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
    expect(ok.plan["colourHex"]).toBe("#3b2a1e");
    expect(String(ok.plan["generatorScript"])).toContain("hairbox/generate.py");
    expect(ok.plan["install"]).toBe(false);

    const hexPlan = planHairGenerate({ ...VALID, colour: "#8A6342" });
    expect(hexPlan.issues).toBeUndefined();
    if (hexPlan.issues === undefined) expect(hexPlan.plan["colourHex"]).toBe("#8a6342");

    const unknownStyle = planHairGenerate({ ...VALID, styleId: "mohawk" });
    expect(unknownStyle.issues?.map((i) => i.message).join(" ")).toMatch(/unknown styleId/);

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

  it("(8) colour resolution: playbook names and hex, nothing guessed", () => {
    expect(resolveHairColour("dark brown")).toEqual({ name: "dark brown", hex: "#3b2a1e" });
    expect(resolveHairColour("#3B2A1E")).toEqual({ name: null, hex: "#3b2a1e" });
    expect(resolveHairColour("grey")?.hex).toBe("#8d8a86");
    expect(resolveHairColour("neon pink")).toBeNull();
    expect(resolveHairColour("#fff")).toBeNull();
    // every playbook natural colour is offered
    for (const name of ["jet black", "black", "dark brown", "chestnut", "light brown", "brown", "auburn", "ginger", "red", "strawberry blonde", "platinum", "blonde", "silver", "grey", "gray", "white", "copper"]) {
      expect(HAIR_COLOURS.some((c) => c.name === name), name).toBe(true);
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
      expect(scaleUp).toBeGreaterThan(1.05);
      const before = child["radii"] as number[];
      const after = child["scaledRadii"] as number[];
      for (let i = 0; i < 3; i += 1) {
        expect(after[i] / before[i], `radii[${i}] ratio`).toBeGreaterThan(scaleUp * 0.98);
        expect(after[i] / before[i], `radii[${i}] ratio`).toBeLessThan(scaleUp * 1.02);
      }
      const adult = run(NURSE_GLB);
      expect(adult["applied"]).toBe(false);
      expect(adult["avatarForGenerate"]).toBe(path.join(REPO, NURSE_GLB));
      // Gathered styles: generate on the original GLB (the Blender path refuses
      // a scaled copy, measured in S1 proof builds); finish scales the groom.
      const groomOnly = run(CHILD_GLB, ["--groom-only"]);
      expect(groomOnly["applied"]).toBe(false);
      expect(groomOnly["groomScaleOnly"]).toBe(true);
      expect(Number(groomOnly["scaleUp"])).toBeGreaterThan(1.05);
      expect(groomOnly["avatarForGenerate"]).toBe(path.join(REPO, CHILD_GLB));
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 600_000);
});

// NOT TESTED: live run() builds (proof builds in S1 RESULT); rendered look; Quest.
