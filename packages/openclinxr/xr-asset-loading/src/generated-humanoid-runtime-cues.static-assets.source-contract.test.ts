import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-asset-loading/src/generated-humanoid-runtime-cues.ts
 */
describe('static-assets source contract: generated-humanoid-runtime-cues', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./generated-humanoid-runtime-cues.ts', import.meta.url), 'utf8');
    expect(source).toContain("roleTintColor");
  });
});
