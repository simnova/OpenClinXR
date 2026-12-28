import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-station-room/src/actor-staging.ts
 */
describe('static-assets source contract: actor-staging', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./actor-staging.ts', import.meta.url), 'utf8');
    expect(source).toContain("runtimeGeneratedSceneObjectName(patientRuntimeHumanoidAsset)");
    expect(source).toContain("runtimeGeneratedSceneObjectName(nurseRuntimeHumanoidAsset)");
    expect(source).toContain("runtimeGeneratedSceneObjectName(spouseRuntimeHumanoidAsset)");
    expect(source).toContain("applyStagedPatientRootTransform({");
    expect(source).toContain("ctx.actorPlacement(clinicalActorId");
    expect(source).toContain("ctx.actorPlacement(familyActorId");
    expect(source).toContain("nameplateLabelForSlot(ctx, \"primary_patient\", patientPlacement.labelPrefix, patientActorId)");
    expect(source).toContain("nameplateLabelForSlot(ctx, \"clinical_team\", nursePlacement.labelPrefix, clinicalActorId)");
    expect(source).toContain("nameplateLabelForSlot(ctx, \"family_or_observer\", spousePlacement.labelPrefix, familyActorId)");
    expect(source).toContain("nurse.name = iwsdkStationSceneObjects.nurseMariaAlvarez");
    expect(source).toContain("spouse.name = iwsdkStationSceneObjects.spouseAnnaHayes");
    expect(source).toMatch(/loadGeneratedHumanoidIntoActorSlot\(/u);
  });
});
