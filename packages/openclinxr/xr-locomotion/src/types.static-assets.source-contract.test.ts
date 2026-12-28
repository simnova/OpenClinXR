import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-locomotion/src/types.ts
 */
describe('static-assets source contract: types', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./types.ts', import.meta.url), 'utf8');
    expect(source).toContain("transitionProbeZ");
    expect(source).toContain("reusableExteriorHiddenForEncounterView");
    expect(source).toContain("portalInteriorHiddenObjectNames");
    expect(source).toContain("noteCaptureLocation: \"reusable_exterior_anteroom\"");
  });
});
