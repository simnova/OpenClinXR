import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-pose/src/supine-articulated-contact.ts
 */
describe('static-assets source contract: supine-articulated-contact', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./supine-articulated-contact.ts', import.meta.url), 'utf8');
    expect(source).toContain("upper_armL");
  });
});
