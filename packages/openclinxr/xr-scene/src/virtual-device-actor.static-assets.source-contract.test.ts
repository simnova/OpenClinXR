import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-scene/src/virtual-device-actor.ts
 */
describe('static-assets source contract: virtual-device-actor', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./virtual-device-actor.ts', import.meta.url), 'utf8');
    expect(source).toContain("openClinXrAffordances");
    expect(source).toContain("dialogue_target");
  });
});
