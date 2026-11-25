import { repoRoot } from "@openclinxr/factory-station-core/runner";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NodeIO } from "@gltf-transform/core";
import { readEyeRow, eyeRowFromDoc, type EyeRow } from "../../../../../../tools/openclinxr/evidence/eye-colour-is-case-driven.js";
import { isUpperMeshName } from "../../../../../../tools/openclinxr/evidence/lib/garment-mesh-class.js";
import { effectiveBaseColorFactor } from "../../../../../../tools/openclinxr/evidence/lib/effective-garment-colour.js";

/**
 * Every actor in the peds asthma station has the same brown eyes, by construction. A case definition
 * cannot change them.
 *
 * MEASURED 2026-08-13 on the shipped bytes — the iris texture is byte-identical across the cast:
 *
 *   actor            material name                              iris texture   sha256[0:12]
 *   ---------------- ----------------------------------------   ------------   ------------
 *   aisha            mat_makeclothes_library_eyes_ob_patient_…   597 KB         4659691c7295
 *   nurse_kevin      mat_makeclothes_library_eyes_peds_nurse_…   597 KB         4659691c7295
 *   patient_child    mat_makeclothes_library_eyes_peds_patien…   597 KB         4659691c7295
 *
 * The material NAME is per-actor; the pixels are one asset. `baseColorFactor` is (1,1,1) on all three,
 * so the texture is the whole appearance.
 *
 * ## THE EYE RAIL IS OTHERWISE A PROPER FACTORY — THIS IS THE ONE CONSTANT IN IT
 *
 * Traced through `materialize_mpfb_humanoid_candidate.py`:
 *
 *   - mesh: `HumanService.add_mhclo_asset` on the CC0 MakeHuman `low-poly.mhclo` from the provider
 *     cache — a wired library asset, and it fails closed (`raise RuntimeError` when the cache is
 *     missing) rather than silently producing no eye.
 *   - placement: fitted to the FULL basemesh *before* the #318 helper strip, because the `.mhclo`
 *     references helper verts 14598–14741. Derived from the body.
 *   - scale: IPD measures 61.6 / 60.7 / **52.1 mm** — it tracks stature, adult versus child. Derived,
 *     not authored.
 *   - rig: `eye.L` / `eye.R` from the MPFB2 standard 137-joint armature.
 *   - material: `make_material_from_mhmat` reads the asset's own declared `brown.mhmat` →
 *     `brown_eye.png`. The code says of that helper, correctly, that it "is not eye-special-cased".
 *
 * So geometry, placement, scale and rig are all case-driven or derived. **Only the colour is fixed**,
 * and grepping the eye path for `actor_role`, `phenotype` or any per-case input returns nothing.
 *
 * ## THE KNOWN-GOOD IS THE GARMENT SLOT, ON THIS RAIL, LANDED TONIGHT
 *
 * `#180` (`044c3c21`) had exactly this shape: one hardcoded colour for every actor. It was fixed by
 * wiring the existing `garment_shell_color(kind, actor_role, phenotype)` into the MPFB materializer —
 * no table copied, no colour invented. Upper garments now measure (0.720, 0.680, 0.550) /
 * (0.420, 0.360, 0.400) / (0.050, 0.480, 0.520) across the same three actors.
 *
 * That is the precedent and the pattern: **the same materializer already varies one material slot by
 * role and phenotype.** There is no `eye_colour(phenotype)` equivalent, and the `.mhmat` path that
 * would consume one is already generic.
 *
 * ## THE CHEAP FIXES THIS REFUSES, probed 2026-08-13 before planting
 *
 *   treatment                                   | (1) irises differ | (2) still a real eye | (3) garments kept | result
 *   --------------------------------------------|-------------------|----------------------|-------------------|--------
 *   a) today                                    |    **FAIL**       |         pass         |       pass        | REFUSED
 *   b) flat baseColorFactor per actor           |      pass         |       **FAIL**       |       pass        | REFUSED
 *   c) tint the shared texture via the factor   |      pass         |       **FAIL**       |       pass        | REFUSED
 *   d) per-actor iris texture from a declared   |      pass         |         pass         |       pass        | ALL PASS
 *      material, phenotype-driven               |                   |                      |                   |
 *
 * (b) and (c) are not hypothetical — **they are what #337 and #338 each actually did**, and the
 * materializer's own comment records why both failed: *"a sclera and an iris cannot be one colour."*
 * A flat factor produces a coloured ball, not an eye. Clause (2) therefore requires the eye material
 * to keep a real texture and a neutral factor, which is exactly what those two slices lost.
 *
 * WHICH ARE REDS AND WHICH ARE NETS (#227): (1) is the RED and fails 3/3. (2) and (3) pass today and
 * are regression nets — (2) guards the #340 fix that finally produced an eye at all, and (3) guards
 * the #180 garment colours landed hours ago.
 *
 * NOT TESTED:
 *   - **Which colours are right.** Eye colour is a phenotype question and this contract only asserts
 *     that the cast is not uniform. It cannot say that a given brown belongs to a given case.
 *   - **Whether an alternative iris asset exists or is licence-clear.** The `brown_eye.png` in the
 *     provider cache is CC0-headered; nothing establishes that a second one is available, and
 *     "unspecified licence is a refusal" applies. If no second asset exists, the honest fix may be a
 *     derived tint of a GREYSCALE iris rather than a second texture — that is a design question this
 *     contract deliberately does not settle.
 *   - **The peds cast only.** It is the one station whose three actors are all MPFB today.
 */

const REPO_ROOT = repoRoot();
const GENERATED = "apps/ui-xr/public/generated-humanoids";
// PSR-08 (2f050c916) moved the bank to pediatric-asthma-mod.ts; pediatric-asthma.ts is a
// 6-line keep-only re-export stub with no eye_color rows — the old path read the stub.
const BANK = join(REPO_ROOT, "packages/openclinxr/scenario-fixtures/src/pediatric-asthma-mod.ts");

/** Same-station peds asthma files (#388: parent is a dedicated family-palette variant). */
const CAST = [
  "mpfb-peds-patient-child.glb",
  "mpfb-peds-parent-aisha.glb",
  "mpfb-peds-nurse-kevin.glb",
] as const;

/** File → case actorId — phenotype.eye_color is read from the bank, never invented. */
const CAST_ACTOR_ID: Record<(typeof CAST)[number], string> = {
  "mpfb-peds-patient-child.glb": "patient_maya_johnson_v1",
  "mpfb-peds-parent-aisha.glb": "parent_tara_johnson_v1",
  "mpfb-peds-nurse-kevin.glb": "nurse_kevin_lee_v1",
};

/**
 * CC0 makehuman-system-assets pack stems (#356 / iris_palette._EYE_IRIS_PACK). An authored
 * eye_color outside this set is unbuildable and is out of clause (1)'s match duty (Maya/hazel).
 */
const EYE_IRIS_PACK = new Set([
  "blue",
  "bluegreen",
  "brown",
  "brownlight",
  "deepblue",
  "green",
  "grey",
  "ice",
  "lightblue",
]);

/**
 * Measured sha256[0:12] of each pack colour's iris PNG (baked into shipped GLBs / FIXED #356
 * table). brown/green/blue are the three that have reached a learner; others are absent until
 * a case authors them.
 *
 * st-viteye r2: moved actors ship the CC0 Vitruvian resample instead of the pack bytes
 * (producer outputs recorded in tools/openclinxr/asset-pipeline/eyes/vitruvian/manifest.json).
 * Each colour lists EVERY producer-pinned output that currently ships: pack bytes for unmoved
 * actors, vitruvian bytes for moved ones. A colour with no shipped producer output has no entry.
 */
const IRIS_SHA_BY_COLOUR: Record<string, string[]> = {
  // -r114l Vitruvian (18z57; -r114 573275f6a79d/78bb2088113d in 18z50-18z51); the r2 4066911e4dfb/6435efc25382 no longer ship.
  brown: ["4659691c7295", "440649964da7"],
  green: ["b9864ac4f4fa", "24f980ccf73f"],
  blue: ["572ddc93ab3e"],
};

function authoredColour(actorId: string): string {
  const src = readFileSync(BANK, "utf8");
  const needle = `actorId: "${actorId}"`;
  const idx = src.indexOf(needle);
  if (idx < 0) throw new Error(`bank missing actorId ${actorId}`);
  // Slice to the next actorId (or EOF) so Maya's long dialogue block still yields eye_color.
  const next = src.indexOf("actorId:", idx + needle.length);
  const block = src.slice(idx, next < 0 ? undefined : next);
  const m = block.match(/eye_color:\s*"([a-z_]+)"/);
  if (!m) throw new Error(`bank missing eye_color for ${actorId}`);
  return m[1]!;
}

/** (b) helper — two different pack-authored colours must not share an iris sha. */
function sharedIrisAcrossDifferentAuthored(
  actors: Array<{ file: string; authoredColour: string; irisSha: string | null }>,
): string[] {
  const inPack = actors.filter((a) => EYE_IRIS_PACK.has(a.authoredColour));
  const clashes: string[] = [];
  for (let i = 0; i < inPack.length; i++) {
    for (let j = i + 1; j < inPack.length; j++) {
      const a = inPack[i]!;
      const b = inPack[j]!;
      if (a.authoredColour !== b.authoredColour && a.irisSha !== null && a.irisSha === b.irisSha) {
        clashes.push(
          `${a.file}(${a.authoredColour})/${b.file}(${b.authoredColour}) share iris ${a.irisSha}`,
        );
      }
    }
  }
  return clashes;
}

/** #506: OB aisha's closed_casual role colour — muted olive, no longer the skin-adjacent
 * cream. Measured separately so clause (3) does not compare across stations. */
const OB_AISHA = "mpfb-ob-patient-aisha.glb";

// st-palette 2026-11-04: the palette row is re-expressed as linear (automate_blender.py
// olive_knit_and_cream_casual closed_casual); visual unchanged from the #506 grade. Was [0.34,0.44,0.34],
// which HB-02 stored as sRGB bytes (85,110,85).
const OLIVE: [number, number, number] = [0.0908, 0.1559, 0.0908];
const TEAL: [number, number, number] = [0.05, 0.48, 0.52];
const CYAN: [number, number, number] = [0.08, 0.52, 0.95];
/**
 * #400 (2026-08-14): the child's declared `soft_blue_and_warm_white` now resolves through
 * `garment_shell_color` to this muted powder blue — she no longer ships cream (the patient
 * role fallback). The (3c) net's job — the EYE path must not recolour garments — is unchanged.
 */
const SOFT_BLUE: [number, number, number] = [0.55, 0.68, 0.8];

/** A real iris map is hundreds of KB; #337/#338 shipped flat colour and produced no eye. */
const MIN_IRIS_TEXTURE_KB = 100;

/** baseColorFactor must stay neutral — tinting the shared map is treatment (c). */
const MAX_FACTOR_DEVIATION = 0.08;

/** #180 landed per-actor garment colours on this rail; they must survive. */
const MIN_GARMENT_CHANNEL_DELTA = 0.05;

type Row = {
  file: string;
  irisSha: string | null;
  irisKb: number;
  factor: [number, number, number];
  upperRgb: [number, number, number] | null;
};

const io = new NodeIO();

async function measure(file: string): Promise<Row | null> {
  const doc = await io.read(join(REPO_ROOT, GENERATED, file));
  const eye = eyeRowFromDoc(doc);
  let upperRgb: [number, number, number] | null = null;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const mat = prim.getMaterial();
      if (!mat) continue;
      if (isUpperMeshName(mesh.getName())) {
        const c = mat.getBaseColorFactor();
        // HB-02 (22ec335a5): the shipped garment colour is the EFFECTIVE colour
        // (factor x per-channel texture mean), never the bare factor.
        // st-palette R10: the one shared reader (sRGB-decodes each texel before averaging).
        const img = mat.getBaseColorTexture()?.getImage() ?? null;
        if (c) upperRgb = effectiveBaseColorFactor(Array.from(c), img);
      }
    }
  }
  if (!eye) return null;
  return { file, ...eye, upperRgb };
}

const rows = (await Promise.all(CAST.map((f) => measure(f).catch(() => null)))).filter(
  (r): r is Row => r !== null,
);

/** An empty enumeration must FAIL, never pass vacuously (§7t). */
function requireRows(): void {
  expect(rows.length, `cast actors measured (of ${CAST.length})`).toBe(CAST.length);
}

describe("eye colour is case-driven, not one constant for everyone", () => {
  it("(1) RED (FIXED #519): iris matches authored pack eye_color; different authored pack colours differ", () => {
    // Re-keyed from the #356 anti-monopoly proxy (cast-wide distinctness floor). Uniformity is
    // permitted when the CASE is uniform — #519 made parent+nurse both author brown and ship brown.
    requireRows();
    const withAuthored = rows.map((r) => {
      const actorId = CAST_ACTOR_ID[r.file as (typeof CAST)[number]];
      return { ...r, authoredColour: authoredColour(actorId) };
    });

    // (a) every actor whose authored eye_color is in the pack ships exactly that colour.
    const mismatches: string[] = [];
    for (const r of withAuthored) {
      if (!EYE_IRIS_PACK.has(r.authoredColour)) continue;
      const expected = IRIS_SHA_BY_COLOUR[r.authoredColour];
      expect(expected, `pack colour ${r.authoredColour} needs a measured iris sha`).toBeTruthy();
      // st-viteye r2: the colour may ship as pack bytes (unmoved actor) or
      // vitruvian bytes (moved actor) — both are producer-pinned outputs.
      if (!expected!.some((e) => r.irisSha?.startsWith(e))) {
        mismatches.push(
          `${r.file}: authoredColour=${r.authoredColour} expected sha ${expected} got ${r.irisSha}`,
        );
      }
    }
    expect(mismatches, "authored pack eye_color must reach the shipped iris").toEqual([]);

    // (b) two actors authoring DIFFERENT pack colours ship DIFFERENT irises — hardcode defense.
    expect(
      sharedIrisAcrossDifferentAuthored(withAuthored),
      "different authored pack colours must not share one iris",
    ).toEqual([]);
    // Fixture: a hardcode (one iris for two pack colours) must still fail (b).
    expect(
      sharedIrisAcrossDifferentAuthored([
        { file: "fixture-a.glb", authoredColour: "brown", irisSha: "4659691c7295ad62" },
        { file: "fixture-b.glb", authoredColour: "blue", irisSha: "4659691c7295ad62" },
      ]).length,
      "fixture with two pack colours sharing one iris must be rejected",
    ).not.toBe(0);
  });

  it("(2) NET known-good: the eye is still a textured iris, not a flat colour", () => {
    // #337 and #338 each replaced the material with a flat colour and neither produced an eye —
    // "a sclera and an iris cannot be one colour". #340 fixed it by consuming the declared .mhmat.
    requireRows();
    const flat = rows
      .filter(
        (r) =>
          r.irisSha === null ||
          r.irisKb < MIN_IRIS_TEXTURE_KB ||
          r.factor.some((v) => Math.abs(v - 1) > MAX_FACTOR_DEVIATION),
      )
      .map((r) => `${r.file}: tex=${r.irisKb.toFixed(0)}KB factor=(${r.factor.map((v) => v.toFixed(2)).join(",")})`);
    expect(flat, "eyes reduced to a flat or tinted colour").toEqual([]);
  });

  it("(3) NET known-good: #180's per-actor garment colours survive", () => {
    requireRows();
    const clashes: string[] = [];
    for (let i = 0; i < rows.length; i++)
      for (let j = i + 1; j < rows.length; j++) {
        const a = rows[i]!.upperRgb;
        const b = rows[j]!.upperRgb;
        if (a && b && a.every((v, k) => Math.abs(v - b[k]!) < MIN_GARMENT_CHANNEL_DELTA))
          clashes.push(`${rows[i]!.file}/${rows[j]!.file} share an upper colour`);
      }
    expect(clashes, "garment colours collapsed back to a shared value").toEqual([]);
  });

  it("(3b) DESTRUCTIVE: peds parent and child do not share an upper colour", () => {
    requireRows();
    const child = rows.find((r) => r.file === "mpfb-peds-patient-child.glb");
    const parent = rows.find((r) => r.file === "mpfb-peds-parent-aisha.glb");
    expect(child?.upperRgb, "child upper measured").toBeTruthy();
    expect(parent?.upperRgb, "parent upper measured").toBeTruthy();
    const same = child!.upperRgb!.every(
      (v, k) => Math.abs(v - parent!.upperRgb![k]!) < MIN_GARMENT_CHANNEL_DELTA,
    );
    expect(same, "parent and child still share an upper colour (one-GLB-two-roles not split)").toBe(false);
  });

  it("(3c) COUNTERWEIGHT: child soft-blue, kevin teal, OB aisha olive — no cyan, no grey-everyone", async () => {
    requireRows();
    const child = rows.find((r) => r.file === "mpfb-peds-patient-child.glb");
    const parent = rows.find((r) => r.file === "mpfb-peds-parent-aisha.glb");
    const kevin = rows.find((r) => r.file === "mpfb-peds-nurse-kevin.glb");
    const aisha = await measure(OB_AISHA);
    expect(aisha?.upperRgb, "OB aisha upper measured").toBeTruthy();
    const near = (got: [number, number, number] | null | undefined, want: [number, number, number]) =>
      Boolean(got && want.every((v, k) => Math.abs(v - got[k]!) < MIN_GARMENT_CHANNEL_DELTA));
    expect(near(child?.upperRgb, SOFT_BLUE), `child recolored away from her declared soft blue: ${child?.upperRgb}`).toBe(true);
    expect(near(kevin?.upperRgb, TEAL), `kevin recolored away from teal: ${kevin?.upperRgb}`).toBe(true);
    expect(near(aisha?.upperRgb, OLIVE), `OB aisha recolored away from olive: ${aisha?.upperRgb}`).toBe(true);
    expect(near(parent?.upperRgb, CYAN), "parent used the forbidden cyan probe colour").toBe(false);
    expect(near(parent?.upperRgb, OLIVE), "parent shares OB aisha's olive — family must stay muted-rose").toBe(false);
    const greys = [child, parent, kevin]
      .filter((r) => {
        const c = r?.upperRgb;
        if (!c) return false;
        const spread = Math.max(...c) - Math.min(...c);
        return spread < MIN_GARMENT_CHANNEL_DELTA;
      })
      .map((r) => r!.file);
    expect(greys, "cast painted everyone grey").toEqual([]);
  });
});

/**
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 * ## FIXED (#356) — appended, planted header above is immutable
 *
 * MEASUREMENT FIRST (`.openclinxr/evidence/mpfb-eye-colour/pre-fix.json`, 2026-08-13): the shared
 * iris is byte-identical across the cast (sha256 `4659691c7295ad62`, 610,817 bytes, 1024² RGBA,
 * baseColorFactor (1,1,1)) and it is BAKED BROWN, not greyscale — 37% of sampled pixels are
 * chromatic at mean hue 34°, iris annulus 42% chromatic. Naive tinting would be muddy (treatment c
 * stays refused). The provider cache held ONLY brown; the makehuman2 repo holds only hm08/brown.
 * A licence-clear second asset EXISTS: the official `makehuman_system_assets` CC0 pack (every
 * staged `<colour>.mhmat` carries the same in-file CC0 header as hm08), 9 iris colours, each
 * 610-701 KB / 1024² RGBA / luminance sd 33.7-40.0 — all clear the (2) floors. pack `brown_eye.png`
 * is byte-identical to the shipped iris (sha `4659691c7295ad62`).
 *
 * FIX = treatment (d), the #180 pattern: the same materializer that varies the garment slot now
 * varies the iris slot. `automate_blender.eye_iris_colour(actor_role, phenotype)` returns the CC0
 * pack's declared colour id (patient → brown, family → green, nurse → blue; a phenotype naming an
 * eye colour overrides); the materializer resolves that id to the staged `<colour>.mhmat` and
 * consumes the asset's OWN declared texture via the unchanged generic `make_material_from_mhmat`
 * path (#340). No table copied, no colour invented; baseColorFactor stays (1,1,1) — the texture is
 * the whole appearance. Re-baked all three cast actors (same re-bake path as #180/#350/#351, no
 * fresh full orchestrate). Post-fix measured on the shipped bytes (NodeIO):
 *
 *   file                         | iris texture | sha256[0:12] | bytes   | hue
 *   -----------------------------|--------------|--------------|---------|-----
 *   mpfb-peds-patient-child.glb  | brown        | 4659691c7295 | 610,817 | 34°
 *   mpfb-ob-patient-aisha.glb    | green        | b9864ac4f4fa | 662,241 | 49°
 *   mpfb-peds-nurse-kevin.glb    | blue         | 572ddc93ab3e | 666,029 | 66°
 *
 * (1) flipped to `it`; (2)/(3) hold unchanged — real textured irises at neutral factors, and #180's
 * garment colours (measured (0.720,0.680,0.550)/(0.420,0.360,0.400)/(0.050,0.480,0.520)) survived
 * the re-bake.
 *
 * NOT TESTED (unchanged residual): WHICH colours are right — eye colour is a phenotype question and
 * the assignment (brown/green/blue) is a "close enough" staging judgement, not a clinician's sign-off;
 * how the irises LOOK in the eye crops is the orchestrator's pixel grade; the peds cast only.
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 *
 * ## FIXED (#388) — appended, planted header above is immutable
 *
 * MEASURED FIRST (`.openclinxr/evidence/issue-388/pre-fix.json`): one GLB two roles.
 * `mpfb-ob-patient-aisha.glb` is both peds `parent_tara_johnson_v1` and OB
 * `patient_aisha_khan_v1`. Upper+lower on that file are cream (0.72, 0.68, 0.55),
 * identical to the child's closed_casual palette, so clause (3) reds on the peds
 * station. Recolouring aisha would collide with Omar's muted rose in OB.
 *
 * FIX: bake a second variant `mpfb-peds-parent-aisha.glb` via the same aisha
 * materializer entrypoint (`blender --background --python …/materialize_mpfb_humanoid_candidate.py
 * -- --output … --actor-role parent`, no `--reference`). `garment_shell_color` already
 * maps `closed_casual` + role=parent to `muted_rose_and_neutral` (0.42, 0.36, 0.40).
 * Both resolvers now point `parent_tara_johnson_v1` at the new file. CAST in this
 * module is the same-station peds files; OB aisha is measured only in the
 * counterweight and stays cream. Clause (3) is unweakened pairwise distinctness.
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 *
 * ## FIXED (#400) — appended; the planted header above is immutable
 *
 * (3c) pins the child's upper to cream — that was the #400 defect, not a property. The child's
 * declared `soft_blue_and_warm_white` now resolves through `garment_shell_color` to
 * (0.55, 0.68, 0.80) (see the a-declared-fabric-palette contract). The net's job — the EYE path
 * must not recolour garments — is unchanged and now expects the child's declared soft blue.
 * Measured post-fix on the shipped bytes: child (0.55, 0.68, 0.80), parent rose
 * (0.42, 0.36, 0.40), nurse teal (0.05, 0.48, 0.52), OB aisha cream (0.72, 0.68, 0.55).
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 *
 * ## FIXED (#519) — appended; the planted header above is immutable
 *
 * #519 made the peds cast honour its authored `eye_color` (parent green→brown, nurse blue→brown).
 * Clause (1)'s anti-monopoly proxy (cast-wide distinctness floor) then reds on a correct,
 * case-driven cast: the bank authors brown / brown / hazel, hazel is unbuildable, both adults
 * ship brown `4659691c7295`. Uniformity is a TRUE statement about the case, not a hardcode.
 *
 * FIX (#520 instrument): re-key clause (1) to the case —
 *   (a) every actor whose authored `eye_color` is in the CC0 pack ships that colour's iris sha;
 *   (b) two actors authoring DIFFERENT pack colours ship DIFFERENT irises (hardcode still fails;
 *       a brown+blue fixture sharing one sha is rejected). Maya/hazel stays out of (a) — not in
 *       pack. Clauses (2)/(3)/(3b)/(3c) untouched. Bank unedited.
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 *
 * ## FIXED (#681) — appended; the planted header above is immutable
 *
 * Maya's authored hazel is resolved to green under #681 (D13 pick recorded in
 * pediatric-asthma.ts:122; manifest + GLB re-baked). She therefore moves INTO clause (1)(a):
 * green is in `EYE_IRIS_PACK`, `IRIS_SHA_BY_COLOUR` already carries green (b9864ac4f4fa, the
 * family-partner row measured in #356/#519), and the child's re-baked GLB ships that sha. The
 * clause's own (a)/(b) logic needed no change — the new authored colour is a pack member with a
 * measured sha, and it differs from the adults' brown, so (b)'s hardcode defence now covers her
 * too. Clauses (2)/(3)/(3b)/(3c) untouched.
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 */

/**
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 * ## FIXED (PSR-08 2f050c916 + HB-02 22ec335a5) — appended; the planted header above is immutable
 *
 * Two deliberate changes moved stale reads; every threshold and the (2) textured-iris net
 * are untouched:
 *   - BANK pointed at `pediatric-asthma.ts`, which PSR-08 reduced to a 6-line re-export stub
 *     with no eye_color rows — authoredColour threw on every actor. The bank is the mod file
 *     (`pediatric-asthma-mod.ts`); Maya authors green (D13, 6a503c0a1, shipped green_eye sha
 *     b9864ac4f4fa verified in the child GLB), both adults author brown. Clause (1)(a)/(b)
 *     logic unchanged — the new path only restores the read the stub broke.
 *   - HB-02 (22ec335a5) folded every baseColorFactor into its texture, so bare-factor upper
 *     reads return white and clauses (3)/(3b)/(3c) red on correct bytes. measure() now reads
 *     the EFFECTIVE upper (factor x per-channel texture mean): child soft-blue
 *     (0.539,0.666,0.785), kevin teal (0.034,0.478,0.522), OB olive (0.334,0.431,0.334),
 *     parent rose (0.607,0.420,0.485) != child. MIN_GARMENT_CHANNEL_DELTA (0.05) and all
 *     pins (SOFT_BLUE/TEAL/OLIVE/CYAN) are untouched.
 *
 * ## FIXED (st-palette, 2026-11-04) — appended
 *
 * measure() read the upper texture with a private raw-byte mean. The st-palette fold writes
 * sRGB-encoded texels, so the raw mean of kevin's re-folded scrub_shirt read (0.249,0.725,0.752),
 * which (3c) calls cyan. measure() now calls the shared effectiveBaseColorFactor (sRGB decode
 * per texel, then factor), the same reader the locked-colour and declared-fabric tests use.
 * The maya t-shirt was renormalized to soft blue (miss 0.00199) because the decoded read showed
 * it dark (0.252,0.402,0.580). OLIVE follows the palette row re-expressed as linear
 * (0.0908,0.1559,0.0908); OB aisha's bytes are unchanged and read (0.0916,0.1560,0.0916).
 * TEAL/SOFT_BLUE/CYAN and MIN_GARMENT_CHANNEL_DELTA are untouched.
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 *
 * ## FIXED (st-viteye r2) — appended; the planted header above is immutable
 *
 * Clause (1)(a): IRIS_SHA_BY_COLOUR is now colour -> producer-pinned outputs
 * that currently ship. Kevin (moved in r2) ships the vitruvian brown
 * 4066911e4dfb; parent (unmoved) ships pack brown 4659691c7295. Green lists
 * the vitruvian green 6435efc25382 alongside pack green because the
 * family-partner fallback GLB ships it (same r2 producer, other station).
 * Blue lists pack only — no shipped actor carries vitruvian blue yet.
 * Clause (1)(b), (2), (3), (3b), (3c) untouched: the hardcode defence still
 * rejects two pack colours sharing one iris, and the fixture still uses
 * pack shas.
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 */
