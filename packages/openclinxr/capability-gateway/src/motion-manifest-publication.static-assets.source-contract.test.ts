import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/capability-gateway/src/motion-manifest-publication.ts
 */
describe('static-assets source contract: motion-manifest-publication', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./motion-manifest-publication.ts', import.meta.url), 'utf8');
    expect(source).toContain("forearmR");
  });
});
