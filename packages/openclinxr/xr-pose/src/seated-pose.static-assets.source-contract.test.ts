import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-pose/src/seated-pose.ts
 */
describe('static-assets source contract: seated-pose', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./seated-pose.ts', import.meta.url), 'utf8');
    expect(source).toContain("openClinXrActiveRoleAnimationClipName");
  });
});
