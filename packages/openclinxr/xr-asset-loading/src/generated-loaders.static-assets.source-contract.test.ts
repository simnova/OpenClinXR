import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-asset-loading/src/generated-loaders.ts
 */
describe('static-assets source contract: generated-loaders', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./generated-loaders.ts', import.meta.url), 'utf8');
    expect(source).toContain("mismatched_placeholder_equipment_glb_suppressed");
    expect(source).toContain("semantic_pediatric_equipment_cues_visible");
    expect(source).toContain("source_materials_preserved_for_clean_comparator_capture_no_runtime_tint");
    expect(source).toContain("source_pose_preserved_for_clean_comparator_capture_no_runtime_posture_override");
    expect(source).toContain("frustum_culling_disabled_for_clean_source_comparator_capture_after_skinned_mesh_bounds_hid_body");
    expect(source).toContain("generated_equipment_asset_loaded");
    expect(source).toContain("generated_equipment_asset_load_failed");
    expect(source).toContain("generated_environment_asset_loaded");
    expect(source).toContain("generated_environment_asset_load_failed");
    expect(source).toContain("generated_humanoid_asset_loaded");
    expect(source).toContain("generated_humanoid_asset_load_failed");
    expect(source).toContain("sceneObjectName: options.objectName");
    expect(source).toContain("addRoleSpecificHumanoidVisuals");
    expect(source).toContain("room_boundary_reference");
    expect(source).toContain("primitive_actor_restored_when_generated_humanoid_asset_unavailable_to_avoid_empty_encounter_scene");
    expect(source).toContain("case_definition_driven_role_pose_applied_to_fallback_actor");
  });
});
