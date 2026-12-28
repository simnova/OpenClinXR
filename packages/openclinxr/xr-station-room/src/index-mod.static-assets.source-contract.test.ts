import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-station-room/src/index-mod.ts
 */
describe('static-assets source contract: index-mod', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./index-mod.ts', import.meta.url), 'utf8');
    expect(source).toContain("suppressed_mismatched_placeholder_environment_for_case_defined_scene_manifest");
    expect(source).toContain("hidden_when_scene_manifest_and_generated_environment_supply_encounter_context");
    expect(source).toContain("runtimeGeneratedSceneObjectName(bundle.environment)");
    expect(source).toContain("defaultPatientActorPlacement,");
    expect(source).toContain("monitor.name = iwsdkStationSceneObjects.monitor");
    expect(source).toContain("selected_scenario_specific_3d_pending_ed_fallback_hidden_to_prevent_false_realism_evidence");
    expect(source).toContain("Scenario-specific 3D bundle is not loaded yet.");
    expect(source).toContain("Fallback bundle hidden");
    expect(source).toContain("Use factory materialization before realism review.");
    expect(source).toContain("belongs_to_dynamic_world_on_encounter_side_of_doorway");
    expect(source).toContain("floor_color_derived_from_environmentId_descriptor");
  });
});
