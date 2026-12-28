import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-station/src/station-equipment-builders.ts
 */
describe('static-assets source contract: station-equipment-builders', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./station-equipment-builders.ts', import.meta.url), 'utf8');
    expect(source).toContain("selectable_equipment_reference");
  });
});
