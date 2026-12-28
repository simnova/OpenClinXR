import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-asset-loading/src/variant-paths.ts
 */
describe('static-assets source contract: variant-paths', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./variant-paths.ts', import.meta.url), 'utf8');
    expect(source).toContain("peds_anny_comfy_masked_skin");
    expect(source).toContain("/cagematch/anny-mpfb2-eye-rig/current/peds_patient_child_mpfb2_eye_rig.glb");
    expect(source).toContain("return \"/generated-humanoids/peds_patient_child.glb\"");
    expect(source).toContain("return \"/generated-humanoids/peds_anxious_parent.glb\"");
    expect(source).toContain("return \"/generated-humanoids/peds_nurse_kevin.glb\"");
    expect(source).toContain("/cagematch/anny-comfy-masked-skin/current/peds_anxious_parent.glb");
    expect(source).toContain("/cagematch/anny-comfy-masked-skin/current/peds_nurse_kevin.glb");
    expect(source).toContain("mpfb-ob-patient-aisha-rigged-candidate.glb");
    expect(source).toContain('humanoidSourceComparator === "peds_anny_real_garment_parent"');
    expect(source).toContain('humanoidSourceComparator === "peds_anny_real_garment_nurse"');
  });
});
