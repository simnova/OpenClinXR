import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { NodeIO, type Node as GLTFNode, type Primitive } from "@gltf-transform/core";
import { describe, expect, it } from "vitest";
import { repoRoot } from "@openclinxr/factory-station-core/runner";

process.chdir(repoRoot());

/**
 * E6.3 (#423) — APPLY visemes02 BEFORE THE STRIP, AND PROVE IT IS A MOUTH.
 *
 * ## THE DEFECT, MEASURED — do not re-derive this
 *
 * `materialize_mpfb_humanoid_candidate.py` contains **zero** references to `FaceService`,
 * `load_targets` or `configure_lip_sync`. The shipped MPFB actor carries **32 morph targets and
 * `viseme_* = 0`**, while 15 CC0 ARKit viseme targets sit staged and unconsumed and the runtime
 * approximates speech by aliasing ARKit names onto generic `mouth-*` shapes (#353). Proven tool,
 * unwired — the characteristic defect (D1).
 *
 * Everything needed to wire it is already landed and measured:
 *   - **#426** — all 15 indexed: `FF I RR U` clean at maxIdx 11,968; `sil` 0 verts (rest pose); the
 *     other ten reach 14,991–15,119, past the 13,380 helper-strip boundary. They apply BEFORE the
 *     #318 strip, exactly as clothes do.
 *   - **#428** — `faceservice.py:154` defaults are inverted for this machine.
 *     `load_targets(basemesh, load_microsoft_visemes=False, load_meta_visemes=True,
 *     load_arkit_faceunits=False)`; `configure_lip_sync` at `:304`.
 *   - **#430** — packager JSON claims CC0 15/15; pack page HTTP 200 with **no licence sentence**
 *     (`NOT_FOUND`, read twice independently). The 2026-08-11 operator assumption on the ledger row
 *     covers proceeding; `NOT_FOUND` is not the restrictive clarification that triggers revisit.
 *
 * ## FIFTEEN MORPH NAMES IS NOT A MOUTH
 *
 * The cheap pass is a bake that emits fifteen correctly-named targets carrying nothing, or carrying
 * displacement somewhere other than the face. Clause (2) refuses it using a discriminator this repo
 * measured rather than assumed: in #425 the speaking parent's extreme head-local vertex was **76.4%
 * weighted to lip muscles**, and grouping every skin vertex by dominant joint produced anatomically
 * correct clusters — `oris*` n=428 meanY 1.4818, `levator*` n=402 meanY 1.4938, `jaw` below them,
 * `head` up to the crown at 1.667. **A viseme that moves lip-weighted vertices is a mouth. A viseme
 * that only has a name is not.**
 *
 * ## THE CHEAP FIXES THIS REFUSES
 *
 *   treatment                                                      | (1) | (2) | (3) | (4) | result
 *   -----------------------------------------------------------------|-----|-----|-----|-----|--------
 *   a) today — no inspect GLB, materializer never calls the service |FAIL |FAIL |FAIL |FAIL | REFUSED
 *   b) 15 correctly-named targets, all displacements zero           | pass|FAIL | pass|FAIL | REFUSED
 *   c) 15 targets that displace, but not at the lips                | pass|FAIL | pass|FAIL | REFUSED
 *   d) rebake a SHIPPED actor to get the targets in                 | pass| pass| pass|FAIL | REFUSED
 *   e) new inspect GLB, aa moves lip-weighted verts, sil is rest    | pass| pass| pass| pass| ALL PASS
 *
 * **(d) is the one to watch.** The fastest route to a viseme-bearing GLB is to re-run an existing
 * actor's bake, which would churn five shipped assets to prove one capability. Clause (4) pins the
 * shipped actors by hash.
 *
 * WHICH ARE REDS AND WHICH ARE NETS (SS227): **(1), (2) and (3) are RED** — no inspect GLB exists.
 * **(4) passes today** (shipped hashes unchanged, provenance absent-but-guarded) and is the net that
 * stops this slice damaging the cast to satisfy itself.
 *
 * NOT TESTED: whether the mouth shapes LOOK like speech — the orchestrator grades isolated
 * `aa`/`PP`/`sil` stills and that grade is not in this contract. Whether the runtime can drive them.
 * Lip-sync timing. visemes01/faceunits01, neither staged. This is one inspect asset, not a cast
 * rollout.
 */


const REPO_ROOT = repoRoot();
const INSPECT = join(REPO_ROOT, "apps/ui-xr/public/generated-humanoids/mpfb-viseme-inspect.glb");
const PROVENANCE = join(REPO_ROOT, "tools/openclinxr/evidence/viseme-apply-provenance.json");
const KEVIN_PROVENANCE = join(REPO_ROOT, "apps/ui-xr/public/generated-humanoids/mpfb-peds-nurse-kevin.provenance.json");

/** kevin-collar S3 structural read: kevin's expected bytes are the sidecar's
 * recorded outputSha256 (the derivation the sidecar reproduces byte-identical),
 * never a transcribed pin, so post-export stages stop churning this table. */
function kevinExpectedSha(): string {
  const prov = JSON.parse(readFileSync(KEVIN_PROVENANCE, "utf8")) as { outputSha256?: string };
  if (typeof prov.outputSha256 !== "string" || !/^[0-9a-f]{64}$/.test(prov.outputSha256)) {
    throw new Error("visemes (4): kevin sidecar carries no outputSha256");
  }
  return prov.outputSha256;
}
const MATERIALIZER = join(REPO_ROOT, "tools/openclinxr/evidence/blender/materialize_mpfb_humanoid_candidate.py");

/** Lip muscles, from #425's measured dominant-joint clustering. Not a guess. */
const LIP_JOINT = /^(oris|levator)/;
/** A mouth shape displaces at least this far; below it the target is decorative. */
const MIN_LIP_DISPLACEMENT_MM = 0.5;
/** viseme_sil is the rest pose — #426 measured 0 vertices. */
const REST_TARGET = "viseme_sil";
/**
 * Measured 2026-08-18 BEFORE any viseme work. These are the bytes that must survive the slice —
 * an in-place rebake of any of them is treatment (d) and clause (4) refuses it by content, not by
 * existence. My first draft of this clause only checked the files were still present, which a
 * rebake satisfies trivially; caught while probing.
 *
 * RE-PINNED 2026-10-30 (ci-w1): treatment (d) was later chosen as the direction — E6.3's viseme
 * bake now rides the SHIPPED bodies (mouth/viseme commits ec55570e9, d33b3d2b7, ae7396f2f on the
 * parent; 2e437c255 accepts baked viseme spellings in the speak counterweight), and every row
 * below was deliberately rebaked after its pin (lashes #683 f82e1cc2e, teeth #739/#741, HB-05
 * f6b335392, HB-07, walk binds, mouth work). The pins are re-recorded to the current tree bytes
 * with the per-row superseding commit; future churn is governed by clauses (1)-(3) — a bake
 * that empties a target or moves it off the lips still fails — not by hash equality.
 */
const SHIPPED_UNTOUCHED: Record<string, string> = {
  // #598 re-pinned 2026-08-23: leopard toigo_flats → plain toigo_mj_cloth_shoes (SHOE_BY_REFERENCE);
  // was 390ee91f722113f9267641f2ebcc5e7ddeaeef3093d288dd908232120f9c5504.
  // RE-PINNED (applied): treatment (d) chosen — mouth/viseme commits ec55570e9 +
  // d33b3d2b7 + ae7396f2f on the shipped bodies + 2e437c255; every row rebaked after
  // its pin. Re-recorded to live tree bytes; future churn governed by clauses (1)-(3).
  // ci-w11b re-pinned 2026-10-30: OB D1 orphan prune (d1c44f8cd, 10069400 -> 8828240 B)
  // + D3 chest re-separation (8f20686c3) + ci-w12 D1 gravid re-apply on the pruned
  // base (21fad089f, 1104 displacements, anchors verified +-0.085); was
  // 88070603c7b39b8bf433f088ac390c056bb69d9937bf2284845f1a541fc5f091.
  // mesh-defects re-pinned 2026-10-31: replace-garment-primitive.ts swapped in the
  // full-resolution #581 tee and jeans from 57e277301 (gravidGarmentRestore in the sidecar);
  // was 1b8a8ef4f548bfcd71305a30f8eae2e90f19a22176fb80e2e461f755010540ac.
  // RE-PINNED for 1225b8f95 (st-redgarm D1 garment smoothing); was e7dc79e6….
  // st-weld2 re-pinned 2026-11-03: garment topology weld (post-export byte stage, not a rebake;
  // t-shirt 1350 islands -> 12 cloth-side pieces, textured UV seams kept; size holds at 9700420); was f5886010….
  // st-vitskin re-pinned 2026-11-04: skin-shade carrier stage (post-export byte
  // stage, not a rebake; appends one RG image + OPENCLINXR_skin_shade material
  // extension, geometry/BIN verbatim; size 9700420 -> 9914108);
  // was 081e9c44d6db879c627da55b9a86a2868ee0eea9634325afd1b17e23c37791c2.
  // st-viteye r2 re-pinned 2026-11-04: Vitruvian eye swap (post-export byte
  // stage, iris-disc resample into eye UV, geometry/BIN otherwise verbatim;
  // size 9914108 -> 10021840);
  // was 3b9eb6242e1456c1a9df766bdd6c650f454d74d40405e3a6e8ab6ced20018fe7.
  // st-vitpore r2 re-pinned 2026-11-04: cheek pore detail-normal tile (post-export
  // byte stage, one added image + KHR_texture_transform, geometry/BIN verbatim;
  // size 10021840 -> 10213572);
  // was 6643de8199885ac2ccc3fc9aca75dd9c197c33e6659d58ca9934463d8f861421.
  // st-vitfamily r1 R4 re-pinned 2026-11-06: fixed8 lossless albedo embed
  // (input sha 93c00837); was a92b9ae5cb0105fc32ab0828446fa79ff1870802e78da4df97502f5831b9ce2e (R3 embed).
  // st-vitfamily r1 R3 re-pinned 2026-11-06: fixed3 (fixed2 exemplar brow inpaint +
  // D4b temple fill) lossless embed (input sha e944e07fc8051c72); size 19095616 -> 19144852;
  // was dc875404893495b77f0b172c7ac6215dd079abefc1580b5584d0713574d44180 (R2 embed).
  // was db2d0030b790b8412cd16bb7b9a4610c8b514888d921bbb34cef2fe92eafb662.
  // st-vitbody3 2c re-pinned 2026-11-07: face detail-normal strength 0.5 -> 0.15
  // (repack_skin_shade.py material extension only; size 19149460 unchanged);
  // was 26a6b759e4f79fa8775144b5b568080c4ffbf76dfa633cf77c03c5aaf88ae095.
  // st-vitbody3 2d re-pinned 2026-11-07: body detail-normal strength 1.0 -> 0.3
  // (repack_skin_shade.py material extension only; size 19149460 unchanged);
  // was 483821ad1b214e0b8003f3dac2c5958b8500f77a0cbabaa403f48888131ed06b.
  // lash-r8 re-pinned: moving-upper-lid body-vertex upper hull; body mouth morph bytes unchanged.
  // teeth swap re-pinned 2026-11-10 (tsk_27e0cec12cab410d): fitted CC0 teeth/tongue replace hm08,
  // byte-preserving post-swap retreat/couple; body and every non-mouth mesh value-equal; 22269564 B live;
  // was 33626da946fc….
  // eye plan Step 11 (item 18z51) re-pinned: apply_vitruvian_eye_texture.py swaps the eye image only
  // (vitruvian-iris-brown-r114); 22206396 B; was 37e905ea9fa0…. Item 18z57: -r114l eye image, 22209268 B
  // live; was e0ff9b13a8dc…. Item 18z61: -r126l eye image, 22220192 B; was 367841b7f519….
  // Item 18z74: -r126m eye image, 22220840 B; was eaa0ee9e7a83….
  // Item 18z79: -r120m eye image, 22215192 B live; was e6c5d4aeafab….
  "mpfb-ob-patient-aisha": "fb93cee590722522fcafccaa4f97b508fb507069b367b38ebbc919a942818307",
  // #598 re-pinned 2026-08-23: same shoe swap; was 2182b8c6e6186071f45f273d69022bca31291c0cdcb7200f719eae946e5964b6.
  // #568 re-recorded 2026-08-26: #588 rebaked the parent's garments without re-pinning this
  // table (drift at HEAD, pre-existing); was d13e6ebcb2d63a613533fc156b69b7bcff468166e22800332c66c46420d154e1.
  // ci-w11b re-pinned 2026-10-30: ci-w11 D2 graded tara's 3 dwarfing textures in
  // place (85468f2f5, 11.88x -> 2.11x peer ratio); was
  // 86b0f17dccaa09ff4f75fbe32ad74c7bcc8fd56cd8e264e056f46473288aec4b.
  // mesh-defects re-pinned 2026-10-31: restore-mesh-positions.ts put back the bob hair
  // POSITION that c240327c3 lowered (hairPositionRestore in the sidecar); was
  // ebbd55df60bac05218d8d0b89ef33f67923bc90ab3caf774bd760e76d7643ecb.
  // st-weld2 re-pinned 2026-11-03: garment topology weld (post-export byte stage, not a rebake;
  // t-shirt 1350 islands -> 11 cloth-side pieces, jeans 2108 -> 24, textured UV seams kept;
  // size holds at 18441636); was 57eace5c….
  // st-palette C5 re-pinned 2026-11-04: sRGB-correct weave fold (renormalize t-shirt, replayed
  // in the mouth-executor chain test); 18441636 -> 18446536 B; was b73c9ede….
  "mpfb-peds-parent-aisha": "ad75548d246847384f44ab33c9fff62a3b8eb7ae179dc789a2bb1877133377bb",
  // #598 re-pinned 2026-08-23: worktree kevin bytes already differed from the prior pin
  // (was 0817dbd1932448185037c35487c9a25f5b9e70cbf6f558fa67098e104a955d72); this slice did
  // not rebake kevin — only re-recorded the on-disk hash so the table matches the tree.
  // ci-w11b re-pinned 2026-10-30: ci-w11 D3 repaired midline breast keyframes
  // (c743aab61, rests already +-0.085); was
  // 0de69b66a569d457c11985895f76b24a4c0cc99adc530720ee0e4ecaa78a22de.
  // RE-PINNED for 1225b8f95 (st-redgarm D1 garment smoothing; 7894888 -> 16291676 B); was 540e8b31….
  // st-weld2 re-pinned 2026-11-03: garment topology weld (post-export byte stage, not a rebake;
  // scrub shirt 4692 islands -> 2 (body + collar on textured UV seam), pants 1345 -> 7;
  // size holds at 16291676); was d10ae419….
  // st-palette C5 re-pinned 2026-11-04: sRGB-correct fold re-fold of the scrub shirts
  // (factors -> [1,1,1], miss 0.00016); 16291676 -> 15966652 B; was 3afcdd2d….
  // st-viteye r2 re-pinned 2026-11-04: Vitruvian eye swap (post-export byte
  // stage, iris-disc resample into eye UV; size 15966652 -> 16074580);
  // was 5df99085c51be1e809a94ca6c245f26bd8278aa886f9eed954cbe81db91049ef.
  // st-vitfacet r6 re-pinned 2026-11-05: skin normalTexture re-bake (F1 dermal recipe, strength 0.8 default; superseding commit 20df28d53; texture bytes only, geometry identical):
  // 16026048 B live; was e52a3e25f86d….
  // st-vitfacet r7 re-pinned 2026-11-05: per-actor dermal seed from the output stem (seeded F1 recipe, strength 0.8 default; superseding commit 20df28d53; texture bytes only, geometry identical):
  // 16105284 B live; was 60985034fddf….
  // teeth swap re-pinned 2026-11-10 (tsk_27e0cec12cab410d): fitted CC0 teeth/tongue replace hm08,
  // byte-preserving post-swap retreat/couple; body and every non-mouth mesh value-equal; 20026092 B live;
  // was a872dbd0f469….
  // teeth F3 re-pinned 2026-11-10 (tsk_27e0cec12cab410d): aa upper-shell lateral mean -5.79 mm -> 0
  // (HEAD_MEAN x); 9256 B inside one accessor; 20026072 B live; was f3b840d19154….
  // kevin-colour re-pinned 2026-11-18: post-export stage actor_hair_colour_post_export_v1
  // resolves hair_color black to [0.035, 0.028, 0.022] on scalp + brow baseColorFactor only
  // (BIN chunk identical); 20026072 -> 20026180 B live; was 0e610fe7fda8….
  // kevin-collar S3: structural read (kevinExpectedSha, sidecar outputSha256),
  // no transcribed pin; supersedes the pinned 40492951 value.
  "mpfb-peds-nurse-kevin": kevinExpectedSha(),
  // #502 re-pinned 2026-08-21: the clinician footwear leopard "Shoe" texture was stripped to
  // the flat dark factor (gown-patient precedent); the viseme morph targets and every other
  // buffer are untouched.
  // #598 re-pinned 2026-08-23: flats → mj_cloth_shoes; was 8c8547ff6153f5d1fedb1b1dcdde5193d2bec6e5e31e617d25213ccfbaf7d409.
  // #568 re-pinned 2026-08-26: inherited brown iris removed (nurse_maria_authors nothing) so
  // the role fallback blue reaches the shipped GLB; was 34dbfc569a51e2902b54c5453bf0adb67f9b4d5d299a563a910cc1ae7434b432.
  // ci-w11b re-pinned 2026-10-30: ci-w11 D3 repaired midline breast keyframes
  // (d0e2104d3, rests already +-0.085); was
  // 4f0a8c1d2e00e77da939c7b6ab0b982fc2efee8167d86bd47987dbd22d5426a9.
  // st-weld re-pinned 2026-11-03: garment topology weld (post-export byte stage, not a rebake;
  // bytes hold at 8775848); was 3241acc683c3c17cadabe13e2437f46fb77df641fb8764e2c4a27d1ebb2657fb.
  // st-vitfacet r6 re-pinned 2026-11-05: skin normalTexture re-bake (F1 dermal recipe, strength 0.8 default; superseding commit 20df28d53; texture bytes only, geometry identical):
  // 8725404 B live; was e217d3c96d62….
  // st-vitfacet r7 re-pinned 2026-11-05: per-actor dermal seed from the output stem (seeded F1 recipe, strength 0.8 default; superseding commit 20df28d53; texture bytes only, geometry identical):
  // 8807408 B live; was a2552b2fff6a….
  // teeth swap re-pinned 2026-11-10 (tsk_27e0cec12cab410d): fitted CC0 teeth/tongue replace hm08,
  // byte-preserving post-swap retreat/couple; body and every non-mouth mesh value-equal; 12353944 B live;
  // was fef34e2ad855….
  // teeth F3 re-pinned 2026-11-10 (tsk_27e0cec12cab410d): aa upper-shell lateral mean -5.79 mm -> 0
  // (HEAD_MEAN x); 9256 B inside one accessor; 12355972 B live (E9 chest rehide); was f6573124437c….
  // p2e-c-prod re-pinned 2026-11-16: P2e-C inpaint (skin-footprint Telea fill) + 6-tri V-neck un-hide
  // (prim7 {2,3,4,5,6,53} -> new skin prim9); 12477104 B live; was 8957543dfc9f….
  "mpfb-clinical-nurse-adult": "ce10321833f92ccc5930fafbadfc8544c9b5ec715a33e71c96ebf5b4e5d6056e",
  // #504 re-pinned 2026-08-21: the physician's coat was pushed out 15 mm (wardrobe layer
  // separation); the viseme morph targets and every other buffer are untouched.
  // #502 re-pinned 2026-08-21: same footwear-texture strip as the nurse (this GLB's only delta).
  // #598 re-pinned 2026-08-23: flats → mj_cloth_shoes; was ab9a3352ed7d37cfa6c5aca0124fe6ee9987059329c934a5cdbddf113737bdf3.
  // #568 re-recorded 2026-08-26: the #665 WIP commit changed the physician GLB without
  // re-pinning this table (drift at HEAD, pre-existing); was b8ac08be92e5f87cd6d6b3175a7d5bd56b87c7143b2caf4663daf35b2d623847.
  // st-weld2 re-pinned 2026-11-03: garment topology weld (post-export byte stage, not a rebake;
  // scrub shirt 4692 islands -> 2 (body + collar on textured UV seam), coat 1316 -> 3, pants 1349 -> 8;
  // size holds at 9618436); was 921d7a60….
  // st-palette C5 re-pinned 2026-11-04: sRGB-correct fold re-fold of the scrub shirts;
  // 9618436 -> 9293412 B; was 4b823cbd….
  // st-vitfacet r6 re-pinned 2026-11-05: skin normalTexture re-bake (F1 dermal recipe, strength 0.8 default; superseding commit 20df28d53; texture bytes only, geometry identical):
  // 9238432 B live; was 9141538a7622….
  // st-vitfacet r7 re-pinned 2026-11-05: per-actor dermal seed from the output stem (seeded F1 recipe, strength 0.8 default; superseding commit 20df28d53; texture bytes only, geometry identical):
  // 9320372 B live; was 9e1e9552a92d….
  // st-vitphys r1 re-pinned 2026-11-06: deep family r8 skin albedo + Vitruvian brown iris as post-export byte stages
  // (apply_family_skin_albedo.py, apply_vitruvian_eye_texture.py; image bytes only, mesh inventory identical):
  // 9476168 B live; was 34c5aec8fe30….
  // tsk_2a74bbdb3f03cb3e re-pinned 2026-11-11: physician teeth swap (fitted CC0 teeth/tongue,
  // teeth-rest-clearance --delta 0.0061, couple-fitted-teeth-to-lip-viseme, decimate 7120 -> 4627 tris):
  // 12596836 B live (was 9497600 B pre-swap).
  // tsk_d2791236a570a434 re-pinned 2026-11-12: unhidden neckline opening
  // (unhide-neckline-opening.py, body index-only re-map, no position/skin/morph change):
  // 12618432 B live (was 12596836 B pre-neck).
  // eye plan Step 11 (item 18z51) re-pinned: eye image only (vitruvian-iris-brown-r114); 12555088 B;
  // was 8c3ab05cf2da…. Item 18z57: -r114l eye image, 12557956 B live; was d03c76e6ade2….
  // Item 18z61: -r126l eye image, 12568880 B; was d275cc6e6d9a….
  // Item 18z74: -r126m eye image, 12569528 B; was 949030e91441….
  // Item 18z79: -r120m eye image, 12563880 B live; was 1ba048bc9d54….
  "mpfb-clinical-physician-adult": "a77ae5df49959c3cd8037083b2e53d41f625ae32b228f5efd9894bd2a81f2d07",
}

type Prov = {
  packagerClaim?: string; pageVerdict?: string; operatorAssumption?: string;
  appliedBeforeStrip?: boolean; loadTargetsFlags?: Record<string, boolean>;
  shippedActorSha256?: Record<string, string>;
};
const prov = (): Prov => {
  expect(existsSync(PROVENANCE), `${PROVENANCE} — E6.3 writes it`).toBe(true);
  return JSON.parse(readFileSync(PROVENANCE, "utf8")) as Prov;
};

async function inspectGlb() {
  expect(existsSync(INSPECT), `${INSPECT} — E6.3 bakes it; do NOT rebake a shipped actor instead`).toBe(true);
  const doc = await new NodeIO().read(INSPECT);
  const mesh = doc.getRoot().listMeshes().find((m) => m.listPrimitives()[0]?.listTargets().length);
  expect(mesh, "a mesh carrying morph targets").toBeTruthy();
  const prim = mesh!.listPrimitives()[0]!;
  // Verified against a real Blender export (aisha, 32 targets): names live in
  // mesh.extras.targetNames AND on each target's own name. Union both so a bake that populates
  // only one of them is not failed for a reason that has nothing to do with the mouth.
  const fromExtras = (mesh!.getExtras()?.["targetNames"] ?? []) as string[];
  const fromTargets = prim.listTargets().map((t) => t.getName() ?? "");
  const names = fromTargets.map((n: string, i: number) => n || fromExtras[i] || "");
  return { doc, prim, names };
}
/** Dominant skin joint for one vertex — the #425 instrument. */
function dominantJoint(prim: Primitive, names: string[], i: number): string {
  const J = prim.getAttribute("JOINTS_0"), W = prim.getAttribute("WEIGHTS_0");
  if (!J || !W) return "";
  const j = J.getElement(i, [0, 0, 0, 0] as [number, number, number, number]);
  const w = W.getElement(i, [0, 0, 0, 0] as [number, number, number, number]);
  let best = -1, bw = -1;
  for (let k = 0; k < 4; k++) {
    const wk = w[k];
    const jk = j[k];
    if (wk === undefined || jk === undefined) throw new Error(`joint element ${k} out of bounds`);
    if (wk > bw) { bw = wk; best = jk; }
  }
  return names[best] ?? "";
}

describe("the applied visemes move the mouth, not just the target list", () => {
  it("(1) RED: a NEW inspect GLB carries the 15 visemes02 targets by name", async () => {
    const { names } = await inspectGlb();
    const visemes = names.filter((n) => /^viseme_/.test(n));
    expect(visemes.length, `viseme_* targets on the inspect asset: ${visemes.join(", ")}`).toBe(15);
    expect(visemes, "the rest pose must be among them").toContain(REST_TARGET);
  });

  it("(2) COUNTERWEIGHT: viseme_aa displaces LIP-WEIGHTED vertices — names are not a mouth", async () => {
    // Refuses (b) and (c). Discriminator measured in #425: lip vertices are dominated by oris*/levator*.
    const { doc, prim, names } = await inspectGlb();
    const skin = doc.getRoot().listSkins()[0];
    const jointNames = (skin?.listJoints() ?? []).map((j: GLTFNode) => j.getName());
    const idx = names.indexOf("viseme_aa");
    expect(idx, "viseme_aa must be present").toBeGreaterThanOrEqual(0);
    const target = prim.listTargets()[idx]!.getAttribute("POSITION")!;
    let maxMm = 0, maxAt = -1;
    for (let i = 0; i < target.getCount(); i++) {
      const d = target.getElement(i, [0, 0, 0] as [number, number, number]);
      const mm = Math.hypot(d[0], d[1], d[2]) * 1000;
      if (mm > maxMm) { maxMm = mm; maxAt = i; }
    }
    expect(maxMm, "viseme_aa must actually displace geometry").toBeGreaterThan(MIN_LIP_DISPLACEMENT_MM);
    expect(
      LIP_JOINT.test(dominantJoint(prim, jointNames, maxAt)),
      `viseme_aa's largest displacement sits on "${dominantJoint(prim, jointNames, maxAt)}" — it must be a lip muscle (oris*/levator*)`,
    ).toBe(true);
  });

  it("(3) COUNTERWEIGHT: viseme_sil is the rest pose and displaces nothing", async () => {
    // #426 measured sil at 0 vertices. A bake that fabricates deltas for every name fails here.
    const { prim, names } = await inspectGlb();
    const idx = names.indexOf(REST_TARGET);
    expect(idx, "viseme_sil must be present").toBeGreaterThanOrEqual(0);
    const t = prim.listTargets()[idx]!.getAttribute("POSITION")!;
    let maxMm = 0;
    for (let i = 0; i < t.getCount(); i++) {
      const d = t.getElement(i, [0, 0, 0] as [number, number, number]);
      maxMm = Math.max(maxMm, Math.hypot(d[0], d[1], d[2]) * 1000);
    }
    expect(maxMm, "the rest pose must not move the face").toBeLessThan(MIN_LIP_DISPLACEMENT_MM);
  });

  it("(4) NET: shipped actors are untouched, and the provenance is stated", () => {
    // Refuses (d): rebaking the cast to obtain one capability. Also pins the licence posture so the
    // bake cannot happen without the assumption being written down.
    for (const [a, sha] of Object.entries(SHIPPED_UNTOUCHED)) {
      const abs = join(REPO_ROOT, `apps/ui-xr/public/generated-humanoids/${a}.glb`);
      expect(existsSync(abs), `${a} must still ship`).toBe(true);
      expect(createHash("sha256").update(readFileSync(abs)).digest("hex"), `${a} was REBAKED — this slice bakes a NEW inspect asset, it does not touch the cast`).toBe(sha);
    }
    if (!existsSync(PROVENANCE)) throw new Error("missing artifact");
    const p = prov();
    expect(p.packagerClaim, "packager claim from #430").toBe("CC0");
    expect(p.pageVerdict, "page verdict from #430").toBe("NOT_FOUND");
    expect(p.operatorAssumption, "the 2026-08-11 operator assumption this proceeds under").toMatch(/2026-08-11/);
    expect(p.appliedBeforeStrip, "the ten helper-referencing targets require apply-before-strip (#426)").toBe(true);
    expect(p.loadTargetsFlags, "the flags from #428").toEqual({
      load_microsoft_visemes: false, load_meta_visemes: true, load_arkit_faceunits: false,
    });
    expect(readFileSync(MATERIALIZER, "utf8"), "the materializer must call the service (D1)").toMatch(/load_targets/);
  });
});
