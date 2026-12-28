import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/asset-registry/src/runtime-bundles.ts
 */
describe('static-assets source contract: runtime-bundles', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./runtime-bundles.ts', import.meta.url), 'utf8');
    expect(source).toContain("ENCOUNTER_LEARNER_RUNTIME_REQUIRED_GATE_IDS");
  });
});
