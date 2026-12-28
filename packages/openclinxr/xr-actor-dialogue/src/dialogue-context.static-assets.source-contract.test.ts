import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-actor-dialogue/src/dialogue-context.ts
 */
describe('static-assets source contract: dialogue-context', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./dialogue-context.ts', import.meta.url), 'utf8');
    expect(source).toContain("case_definition_driven_expression_selection");
  });
});
