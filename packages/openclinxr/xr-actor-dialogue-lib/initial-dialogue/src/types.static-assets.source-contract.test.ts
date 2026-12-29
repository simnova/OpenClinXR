import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-actor-dialogue-lib/initial-dialogue/src/types.ts
 */
describe('static-assets source contract: types', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./types.ts', import.meta.url), 'utf8');
    expect(source).toContain("humanoidSourceComparator");
    expect(source).toContain("peds_anny_school_age_mpfb2_eye_patient");
    expect(source).toContain("/cagematch/anny-school-age/current/peds_patient_child_mpfb2_eye.glb");
    expect(source).toContain("/cagematch/anny-real-garment/current/peds_patient_child_real_garment.glb");
    expect(source).toContain("/cagematch/anny-real-garment/current/ed_chest_pain_patient_real_garment.glb");
    expect(source).toContain("realGarmentParentAssetPath");
    expect(source).toContain("realGarmentNurseAssetPath");
    expect(source).toContain("schoolAgePatientAssetPath");
    expect(source).toContain("realGarmentPatientAssetPath");
    expect(source).toContain("latestSequenceActorIds");
    expect(source).toContain("actor_player_sample_fallback");
    expect(source).toContain("scenePlacementEvidenceAllowed: false");
    expect(source).toContain("learnerLaunchAllowed: false");
    expect(source).toContain("questEvidenceRefreshAllowed: false");
    expect(source).toContain("productionAssetReadinessClaimed: false");
    expect(source).toContain("clinicalValidityClaimed: false");
    expect(source).toContain("scoringValidityClaimed: false");
  });
});
