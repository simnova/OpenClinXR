import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-asset-loading/src/clip-names.ts
 */
describe('static-assets source contract: clip-names', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./clip-names.ts', import.meta.url), 'utf8');
    expect(source).toContain("registerGeneratedHumanoidAnimation");
    expect(source).toContain("openclinxr_mpfb2_eye_look_probe");
  });
});
