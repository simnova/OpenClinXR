import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-actor-dialogue/src/speech.ts
 */
describe('static-assets source contract: speech', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./speech.ts', import.meta.url), 'utf8');
    expect(source).toContain("scenarioDialogueEmotionContext");
    expect(source).toContain("caseDefinitionRuntimeSignals");
  });
});
