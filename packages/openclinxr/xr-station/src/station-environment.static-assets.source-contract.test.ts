import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-station/src/station-environment.ts
 */
describe('static-assets source contract: station-environment', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./station-environment.ts', import.meta.url), 'utf8');
    expect(source).toContain("dynamic_encounter_world_floor_from_environment_descriptor");
  });
});
