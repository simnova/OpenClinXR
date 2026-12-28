import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/rest/src/api-route-support.ts
 */
describe('static-assets source contract: api-route-support', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./api-route-support.ts', import.meta.url), 'utf8');
    expect(source).toContain("evaluateEncounterRuntimeLearnerUseGate");
    expect(source).toContain("caseDefinedHumanoidRuntimeHandoff");
    expect(source).toContain("from \"@openclinxr/scenario-fixtures\"");
  });
});
