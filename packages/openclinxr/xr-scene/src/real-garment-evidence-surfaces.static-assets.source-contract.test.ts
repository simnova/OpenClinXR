import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-scene/src/real-garment-evidence-surfaces.ts
 */
describe('static-assets source contract: real-garment-evidence-surfaces', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./real-garment-evidence-surfaces.ts', import.meta.url), 'utf8');
    expect(source).toContain("role_mesh_clothing");
    expect(source).toContain("anny_base_role_clothing_material_not_real_garment_evidence_surface");
    expect(source).toContain("static_bind_shape_reparent_for_sleeve_deform_capture_no_axis_bake");
    expect(source).toContain("openClinXrSleeveDeformEvidence");
    expect(source).toContain("skinned_garment_sleeves_from_phenotype_garmentLayers");
    expect(source).toContain("parent_cardigan_casual_top");
    expect(source).toContain("nurse_scrub");
    expect(source).toContain("openClinXrGarmentYUpOrientApplied");
    expect(source).toContain("baked_neg_x_90_static_reparent_for_sleeve_deform_capture");
    expect(source).toContain("openClinXrGarmentSkinDetachedForCapture");
    expect(source).toContain("y_up_capture_evidence");
  });
});
