import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/asset-registry/src/bundle-inspection.ts
 */
describe('static-assets source contract: bundle-inspection', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./bundle-inspection.ts', import.meta.url), 'utf8');
    expect(source).toContain("bundleUsesOnlyApprovedLocalFixtureAssets");
  });
});
