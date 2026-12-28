import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-asset-loading/src/index.ts
 */
describe('static-assets source contract: index', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    // ID3: configureSemanticRolePoseOverlay / addActorSpecificIdentityVariantCue
    // unpublished from the entry; their behaviour is asserted through
    // addRoleSpecificHumanoidVisuals in asset-loading.test.ts.
    expect(source).toContain("addReusableExteriorPreEncounterRoom");
  });
});
