import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-scene-cues/src/nameplates.ts
 */
describe('static-assets source contract: nameplates', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./nameplates.ts', import.meta.url), 'utf8');
    expect(source).toContain("hidden_in_generated_encounter_scene_unless_identity_debug_capture");
    expect(source).toContain(".actor-nameplate.");
  });
});
