import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-station/src/station-equipment-catalog.ts
 */
describe('static-assets source contract: station-equipment-catalog', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./station-equipment-catalog.ts', import.meta.url), 'utf8');
    expect(source).toContain("ecg-cart-12-lead.glb");
    expect(source).toContain("iv-pole-with-pump.glb");
  });
});
