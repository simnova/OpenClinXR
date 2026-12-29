import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The GLB catalogue is derived from the one room equipment list in
 * @openclinxr/equipment-binding, so this file names that list instead of
 * copying model file names. The list test beside the builders proves the
 * derived map matches the list entries.
 * Owns: packages/openclinxr/xr-station/src/station-equipment-catalog.ts
 */
describe('static-assets source contract: station-equipment-catalog', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./station-equipment-catalog.ts', import.meta.url), 'utf8');
    expect(source).toContain("ROOM_EQUIPMENT_ITEMS");
    expect(source).toContain("REAL_EQUIPMENT_GLTF_BY_ID");
  });
});
