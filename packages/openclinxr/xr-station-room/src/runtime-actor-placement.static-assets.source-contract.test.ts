import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-station-room/src/runtime-actor-placement.ts
 */
describe('static-assets source contract: runtime-actor-placement', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./runtime-actor-placement.ts', import.meta.url), 'utf8');
    expect(source).toContain("hasVector3(placement?.position) ? placement.position : input.fallback.position");
    expect(source).toContain("scale: hasVector3(placement?.scale) ? placement.scale : input.fallback.scale");
  });
});
