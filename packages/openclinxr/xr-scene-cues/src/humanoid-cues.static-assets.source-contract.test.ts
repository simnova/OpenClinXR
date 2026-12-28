import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-scene-cues/src/humanoid-cues.ts
 */
describe('static-assets source contract: humanoid-cues', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./humanoid-cues.ts', import.meta.url), 'utf8');
    expect(source).toContain("hidden_in_generated_encounter_scene_unless_affordance_evidence_capture");
    expect(source).toContain("face_lip_eye_rig_contract_cue");
    expect(source).toContain("physician_interaction_target_cue");
    expect(source).toContain("group.visible = false");
    expect(source).toContain("openClinXrRagdollCollisionProxy");
    expect(source).toContain("openClinXrPhysicianInteractionTarget");
    expect(source).toContain("asset_surface_features_only_no_runtime_proxy_overlay");
    expect(source).toContain("generated_humanoid_asset_surface_detail_preferred");
    expect(source).toContain("Local real Anny source + Blender procedural candidate GLB carries");
    expect(source).toContain("phoneme-mouth-cue");
    expect(source).toContain("eye-gaze-cue");
    expect(source).toContain("eye-focus-cue");
    expect(source).toContain("dialogue_gaze_target_cue");
    expect(source).toContain("dialogue_eye_focus_target_cue");
    expect(source).toContain("generated_humanoid_hair_clothing_eye_detail_cue");
  });
});
