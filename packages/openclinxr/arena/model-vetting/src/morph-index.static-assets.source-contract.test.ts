import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/arena/model-vetting/src/morph-index.ts
 */
describe('static-assets source contract: morph-index', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./morph-index.ts', import.meta.url), 'utf8');
    expect(source).toContain("openclinxr_mouth_open");
  });
});
