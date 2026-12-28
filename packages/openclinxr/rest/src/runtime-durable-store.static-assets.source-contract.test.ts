import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/rest/src/runtime-durable-store.ts
 */
describe('static-assets source contract: runtime-durable-store', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./runtime-durable-store.ts', import.meta.url), 'utf8');
    expect(source).toContain("examEquivalenceGate");
  });
});
