import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-trace-readiness/src/peds-actor-playback.ts
 */
describe('static-assets source contract: peds-actor-playback', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./peds-actor-playback.ts', import.meta.url), 'utf8');
    expect(source).toContain("review-only actor-player metadata");
    expect(source).toContain("local_desktop_preview_from_bundle_dialogue_or_actor_player_samples");
    expect(source).toContain("local_actor_player_runtime_preview_not_readiness");
    expect(source).toContain("live preview");
  });
});
