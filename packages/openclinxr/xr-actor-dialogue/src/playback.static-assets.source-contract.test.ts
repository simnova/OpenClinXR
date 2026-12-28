import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-actor-dialogue/src/playback.ts
 */
describe('static-assets source contract: playback', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./playback.ts', import.meta.url), 'utf8');
    expect(source).toContain("playPedsActorPlayerRuntimeSequence");
  });
});
