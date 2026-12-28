import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-humanoid-animation-evidence/src/humanoid-animation-evidence-observer.ts
 */
describe('static-assets source contract: humanoid-animation-evidence-observer', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./humanoid-animation-evidence-observer.ts', import.meta.url), 'utf8');
    expect(source).toContain("recordMouthGazePoseComparatorEvidence");
  });
});
