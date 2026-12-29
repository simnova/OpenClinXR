/**
 * Specifier extraction helpers extracted from architecture-rules
 * `station-role-boundaries.ts` (RI11). Pure functions on source text.
 */

const SPECIFIER_PATTERN = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(["'])([^"']+)\1/gu;

/** Static imports, re-exports, side-effect imports and literal dynamic imports. */
export function specifiersInSource(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(SPECIFIER_PATTERN)) {
    const specifier = match[2];
    if (specifier !== undefined && specifier !== "") out.push(specifier);
  }
  return out;
}

/** Splits `@scope/name[/rest...]`; returns null for relative or unscoped specifiers. */
export function splitBareSpecifier(specifier: string): {
  name: string;
  subpath?: string;
} | null {
  if (specifier.startsWith(".") || specifier.startsWith("/")) return null;
  const match = /^(@[^/]+\/[^/]+)(?:\/(.+))?$/u.exec(specifier);
  if (match === null) return null;
  const name = match[1];
  const rest = match[2];
  if (name === undefined) return null;
  if (rest === undefined || rest === "") return { name };
  return { name, subpath: `./${rest}` };
}
