import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/rest/src/routes/scenario-scene-generation-routes.ts
 */
describe('static-assets source contract: scenario-scene-generation-routes', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./scenario-scene-generation-routes.ts', import.meta.url), 'utf8');
    expect(source).toContain("quest_runtime_evidence");
    expect(source).toContain("affectTimeline");
  });
});
