import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/rest/src/api-types.ts
 */
describe('static-assets source contract: api-types', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./api-types.ts', import.meta.url), 'utf8');
    expect(source).toContain("runtime_realism_evidence");
    expect(source).toContain("visual_qa_evidence");
  });
});
