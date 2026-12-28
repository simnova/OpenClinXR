import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-asset-loading/src/morph-helpers.ts
 */
describe('static-assets source contract: morph-helpers', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./morph-helpers.ts', import.meta.url), 'utf8');
    expect(source).toContain("zero_imported_default_morph_weights_on_load");
    expect(source).toContain("Array.from({ length: morphTargetCount }, () => 0)");
    expect(source).toContain("morphTargetInfluences = Array.from");
    expect(source).toContain("all_imported_morph_targets_zeroed_until_runtime_speech_expression_sets_controlled_weights");
  });
});
