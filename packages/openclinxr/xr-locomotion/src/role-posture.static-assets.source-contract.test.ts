import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-locomotion/src/role-posture.ts
 */
describe('static-assets source contract: role-posture', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./role-posture.ts', import.meta.url), 'utf8');
    expect(source).toContain("pediatric_asthma_hunched_work_of_breathing_pose_cue");
    expect(source).toContain("pediatric_patient_case_role_distinct_from_adult_actor_pose_cue");
    expect(source).toContain("nurse_adult_clinical_silhouette_cue");
    expect(source).toContain("nurse_asymmetric_equipment_attention_pose_cue");
    expect(source).toContain("adult_family_member_silhouette_cue");
    expect(source).toContain("parent_asymmetric_anxiety_pose_cue");
    expect(source).toContain("humanoid.rotation.y = 0");
    expect(source).toContain("patient_chest_pain_guarding_pose_cue");
    expect(source).toContain("case_definition_driven_patient_pose_not_chest_pain_default");
    expect(source).toContain("openClinXrScenarioDerivedPosture");
  });
});
