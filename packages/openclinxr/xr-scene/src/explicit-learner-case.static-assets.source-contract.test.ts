import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-scene/src/explicit-learner-case.ts
 */
describe('static-assets source contract: explicit-learner-case', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./explicit-learner-case.ts', import.meta.url), 'utf8');
    expect(source).toContain("openclinxrScenarioId");
    expect(source).toContain("dialogueTraceTags");
  });
});
