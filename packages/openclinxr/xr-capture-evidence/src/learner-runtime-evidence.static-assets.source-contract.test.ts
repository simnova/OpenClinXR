import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-capture-evidence/src/learner-runtime-evidence.ts
 */
describe('static-assets source contract: learner-runtime-evidence', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./learner-runtime-evidence.ts', import.meta.url), 'utf8');
    expect(source).toContain("readRuntimeActorEquipmentMaterializationGate(bundle)");
  });
});
