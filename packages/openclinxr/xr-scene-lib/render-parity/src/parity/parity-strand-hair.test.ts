/**
 * r5a2: parity strand-hair mask mechanism + subject mask table.
 *
 * Imports route through parity-materials.js (already counted by the
 * xr-scene testInternalImports ceiling — see parity-dispatch-contract.test.ts
 * in render-parity for the routing side of "strand path only reachable from
 * a parity spec": `strandHair` is a parity-only key in isParitySpec, so a
 * strandHair spec can never boot the restored plain lab).
 */

import { applyMaskMaterials } from "@xr-scene-lib/render-parity";
import { DoubleSide, Group, Mesh, MeshStandardMaterial, ShaderMaterial } from "three";
import { describe, expect, it } from "vitest";

function strandLodMaterial(): ShaderMaterial {
  const material = new ShaderMaterial({
    vertexShader: "vec3 hairStrandPoint(float t) { return vec3(t); } void main() {}",
    fragmentShader: "void main() {}",
  });
  material.uniforms["uGuideTex"] = { value: { image: { data: new Float32Array(4) } } };
  return material;
}


function categoryOf(materialName: string): string {
  const root = new Group();
  const mesh = new Mesh(undefined, new MeshStandardMaterial({ name: materialName }));
  root.add(mesh);
  applyMaskMaterials(root);
  return (mesh.material as MeshStandardMaterial).name.replace("parity_mask_", "");
}

describe("r5a2 mask table extensions (Aisha entries unchanged)", () => {
  it("Aisha entries still map as before", () => {
    expect(categoryOf("mpfb_skin_ob_patient_aisha_v1")).toBe("skin");
    expect(categoryOf("openclinxr_fitted_hair_toigo_blunt_bob_with_bangs_mpfb_ob_patient_aisha_v1_mat")).toBe("hair");
    expect(categoryOf("mat_makeclothes_library_toigo_t_shirt")).toBe("clothing");
  });

  it("nurse materials map to skin / clothing / hair / teeth", () => {
    expect(categoryOf("mpfb_skin_ed_chest_pain_nurse_adult")).toBe("skin");
    expect(categoryOf("mat_makeclothes_library_scrub_shirt")).toBe("clothing");
    expect(categoryOf("mat_makeclothes_library_scrub_pants")).toBe("clothing");
    expect(categoryOf("openclinxr_fitted_hair_toigo_blunt_bob_mpfb_ed_chest_pain_nurse_adult_mat")).toBe("hair");
    expect(categoryOf("openclinxr_fitted_eyebrow_mindfront_eyebrows_06_mpfb_ed_chest_pain_nurse_adult_mat")).toBe("hair");
    expect(categoryOf("openclinxr_fitted_eyelash_mindfront_eyelashes_01_mpfb_ed_chest_pain_nurse_adult_mat")).toBe("hair");
    expect(categoryOf("mat_openclinxr_fitted_teeth_mpfb_ed_chest_pain_nurse_adult_mesh")).toBe("teeth");
    expect(categoryOf("mat_openclinxr_fitted_tongue_mpfb_ed_chest_pain_nurse_adult_mesh")).toBe("teeth");
  });

  it("Robert materials map to skin / clothing / hair / teeth", () => {
    expect(categoryOf("mpfb_skin_robert_reference")).toBe("skin");
    expect(categoryOf("openclinxr_real_garment_hospital_gown_phenotype_L0.001")).toBe("clothing");
    expect(categoryOf("openclinxr_fitted_hair_toigo_blunt_bob_with_bangs_mpfb_robert_reference_mat")).toBe("hair");
    expect(categoryOf("mat_openclinxr_fitted_teeth_mpfb_robert_reference_mesh")).toBe("teeth");
  });
});

describe("r5a2 strand flat-ID mask", () => {
  it("flat-IDs strand LOD ribbons, hides the tinted scalp, and IDs skin", () => {
    const root = new Group();
    const strand = new Group();
    strand.name = "strand_hair";
    const lod = new Mesh(undefined, strandLodMaterial());
    const scalp = new Mesh(undefined, new MeshStandardMaterial());
    scalp.name = "strand_hair_scalp";
    strand.add(lod, scalp);
    const skinMat = new MeshStandardMaterial({ name: "mpfb_skin_ed_chest_pain_nurse_adult" });
    const skin = new Mesh(undefined, skinMat);
    root.add(strand, skin);

    const readback = applyMaskMaterials(root);

    const lodMat = lod.material as ShaderMaterial;
    expect(lodMat.name).toBe("parity_mask_strand_hair");
    expect(lodMat.fragmentShader).toContain("vCoverageThreshold >= vCoverage");
    expect(lodMat.fragmentShader).toContain("vec4(1.0, 1.0, 0.0, 1.0)");
    expect(lodMat.vertexShader).toContain("hairStrandPoint");
    // The shipped uniforms (guide texture etc.) are shared, not re-created.
    expect(lodMat.uniforms["uGuideTex"]).toBeDefined();
    expect(scalp.visible).toBe(false);
    expect((skin.material as MeshStandardMaterial).name).toBe("parity_mask_skin");
    expect(readback.strandHair).toEqual({ lodMeshes: 1, scalpMeshesHidden: 1 });
    expect(readback.categories["hair"]).toBe(1);
    expect(readback.categories["skin"]).toBe(1);
  });

  it("keeps the original material side on the flat mask (DoubleSide gown)", () => {
    const root = new Group();
    const gownMat = new MeshStandardMaterial({
      name: "openclinxr_real_garment_hospital_gown_phenotype_L0.001",
      side: DoubleSide,
    });
    const gown = new Mesh(undefined, gownMat);
    root.add(gown);
    applyMaskMaterials(root);
    expect((gown.material as MeshStandardMaterial).side).toBe(DoubleSide);
    expect((gown.material as MeshStandardMaterial).name).toBe("parity_mask_clothing");
  });

  it("maps the material-less declared-layers stub mesh to hidden", () => {
    const root = new Group();
    const stub = new Mesh(undefined, new MeshStandardMaterial());
    stub.name = "openclinxr_declared_upper_layers__hospital_gown_mesh";
    root.add(stub);
    const readback = applyMaskMaterials(root);
    expect((stub.material as MeshStandardMaterial).name).toBe("parity_mask_hidden");
    expect(readback.categories["hidden"]).toBe(1);
  });

  it("refuses a strand_hair mesh without the shipped strand vertex shader", () => {
    const root = new Group();
    const strand = new Group();
    strand.name = "strand_hair";
    strand.add(new Mesh(undefined, new MeshStandardMaterial()));
    root.add(strand);
    expect(() => applyMaskMaterials(root)).toThrow(/shipped strand vertex shader/);
  });
});
