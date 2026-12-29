import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-humanoid-animation-lib/face-rig/src/face-rig.ts
 */
describe('static-assets source contract: face-rig', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./face-rig.ts', import.meta.url), 'utf8');
    expect(source).toContain("openClinXrFaceRigRuntimeCue");
    expect(source).toContain("openclinxr_left_upper_eyelid_blink_control");
    expect(source).toContain("openclinxr_right_upper_eyelid_blink_control");
    expect(source).toContain("&& \"scale\" in existing");
  });
});
