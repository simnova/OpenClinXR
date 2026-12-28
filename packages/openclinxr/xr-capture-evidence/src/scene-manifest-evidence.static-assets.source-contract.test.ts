import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('static-assets source contract: scene-manifest-evidence', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./scene-manifest-evidence.ts', import.meta.url), 'utf8');
    expect(source).toContain('case humanoid contract ${evidence.actorCount} actors');
  });
});
