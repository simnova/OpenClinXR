import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-asset-loading/src/role-visuals.ts
 */
describe('static-assets source contract: role-visuals', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./role-visuals.ts', import.meta.url), 'utf8');
    expect(source).toContain("pediatric-patient-left-arm-hunched-breathing-pose-cue");
    expect(source).toContain("nurse-reaching-to-oxygen-equipment-pose-cue");
    expect(source).toContain("parent-supportive-hand-to-chest-pose-cue");
    expect(source).toContain("semantic_role_pose_overlay_hidden_unless_affordance_or_debug_capture");
    expect(source).toContain("pediatric-small-stature-band-cue");
    expect(source).toContain("nurse-scrub-v-neck-role-cue");
    expect(source).toContain("parent-civilian-shoulder-bag-cue");
    expect(source).toContain("pediatric-nebulizer-mask-face-cue");
    expect(source).toContain("pediatric-oxygen-tubing-work-of-breathing-cue");
    expect(source).toContain("family-parent-hand-to-chest-anxiety-cue");
    expect(source).toContain("pediatric_nebulizer_mask_face_cue");
    expect(source).toContain("family_parent_hand_to_chest_anxiety_cue");
    expect(source).toContain("patient-hospital-gown-torso");
    expect(source).toMatch(/[Pp]refix\(\)\}\.patient-hospital-gown-torso/u);
    expect(source).toMatch(/[Pp]refix\(\)\}\.nurse-role-badge-cue/u);
    expect(source).toMatch(/[Pp]refix\(\)\}\.family-civilian-cardigan-cue/u);
    expect(source).toContain("nurse-role-badge-cue");
    expect(source).toContain("family-civilian-cardigan-cue");
    expect(source).toContain("ob-pregnancy-abdomen-silhouette-cue");
    expect(source).toContain("clinic-rlq-abdominal-pain-cue");
    expect(source).toContain("oncology-family-tissue-emotion-cue");
    expect(source).toContain("postop-abdominal-dressing-cue");
    expect(source).toContain("actor-specific-hair-cap-variant-cue");
    expect(source).toContain("actor_specific_clothing_accent_variant_cue");
    expect(source).toContain("actor-specific-face-tone-and-cheek-volume-cue");
    expect(source).toContain("left-eye-gaze-anchor-cue");
    expect(source).toContain("right-eye-gaze-anchor-cue");
    expect(source).toContain("emotion-mouth-line-viseme-anchor-cue");
    expect(source).toContain("emotion-brow-tension-cue");
    expect(source).toContain("actor-specific-clothing-layer-silhouette-cue");
    expect(source).toContain("reused_between_encounters_for_doorway_orientation_and_patient_note_capture_only");
    expect(source).toContain("clinical_world_beyond_doorway_is_generated_from_active_encounter_runtime_bundle");
    expect(source).toContain("static_reusable_wall_segment_leaving_dynamic_encounter_window_open");
    expect(source).toContain("crossing_threshold_enters_dynamic_encounter_world");
    expect(source).toContain("note_capture_affordance_reused_outside_dynamic_clinical_world");
    expect(source).toContain("actor_identity_cues_derive_from_encounter_runtime_theme_when_assets_are_reused");
  });
});
