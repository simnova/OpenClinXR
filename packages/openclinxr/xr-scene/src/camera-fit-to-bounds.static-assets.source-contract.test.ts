import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-scene/src/camera-fit-to-bounds.ts
 */
describe('static-assets source contract: camera-fit-to-bounds', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./camera-fit-to-bounds.ts', import.meta.url), 'utf8');
    expect(source).toContain("openclinxrPortalStart");
  });
});
