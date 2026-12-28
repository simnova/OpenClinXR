import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-scene/src/infinigen-station-environment.ts
 */
describe('static-assets source contract: infinigen-station-environment', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./infinigen-station-environment.ts', import.meta.url), 'utf8');
    expect(source).toContain("buildStationEnvironment");
  });
});
