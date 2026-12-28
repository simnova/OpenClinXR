import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-humanoid-animation-evidence/src/gaze-evidence.ts
 */
describe('static-assets source contract: gaze-evidence', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./gaze-evidence.ts', import.meta.url), 'utf8');
    expect(source).toContain("local_dialogue_phoneme_viseme_mapping");
    expect(source).toContain("activeActorRealismLaunchBadge");
    expect(source).toContain("buildRuntimeActorRealismLaunchBadge");
    expect(source).toContain("production_lip_sync");
    expect(source).toContain("production_eye_tracking");
  });
});
