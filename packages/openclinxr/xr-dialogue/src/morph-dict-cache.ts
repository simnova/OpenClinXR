import { resolveMorphTarget } from "@openclinxr/asset-registry";

type DictEntry = {
  keyCount: number;
  names: Set<string>;
  lower: Set<string>;
  resolve: Map<string, string | null>;
  index: Map<string, number | undefined>;
};

const entries = new WeakMap<Record<string, number>, DictEntry>();

function entryFor(dict: Record<string, number>): DictEntry {
  const keys = Object.keys(dict);
  const hit = entries.get(dict);
  if (hit && hit.keyCount === keys.length) return hit;
  const fresh: DictEntry = {
    keyCount: keys.length,
    names: new Set(keys),
    lower: new Set(keys.map((k) => k.toLowerCase())),
    resolve: new Map(),
    index: new Map(),
  };
  entries.set(dict, fresh);
  return fresh;
}

// Cached name set for one dictionary; revalidated by key count.
export function cachedDictNames(dict: Record<string, number>): Set<string> {
  return entryFor(dict).names;
}

// Cached lower-cased name set; same revalidation.
export function cachedDictLowerSet(dict: Record<string, number>): Set<string> {
  return entryFor(dict).lower;
}

// Cached resolveMorphTarget per dictionary and canonical name.
export function cachedResolveMorphTarget(dict: Record<string, number>, canonical: string): string | null {
  const entry = entryFor(dict);
  const hit = entry.resolve.get(canonical);
  if (hit !== undefined) return hit;
  const resolved = resolveMorphTarget(canonical, entry.names);
  entry.resolve.set(canonical, resolved);
  return resolved;
}

// Cached dictionary index per canonical name.
export function cachedResolveMorphIndex(dict: Record<string, number>, canonical: string): number | undefined {
  const entry = entryFor(dict);
  const hit = entry.index.get(canonical);
  if (hit !== undefined) return hit;
  const resolved = cachedResolveMorphTarget(dict, canonical);
  const index = resolved === null ? undefined : dict[resolved];
  const out = typeof index === "number" && Number.isInteger(index) ? index : undefined;
  entry.index.set(canonical, out);
  return out;
}

const tokenMemo = new Map<string, string>();

// Memoised viseme token for a weight key (viseme_OU -> ou).
export function visemeToken(key: string): string {
  const hit = tokenMemo.get(key);
  if (hit !== undefined) return hit;
  const lower = key.toLowerCase();
  const token = lower.startsWith("viseme_") ? lower.slice("viseme_".length) : lower;
  tokenMemo.set(key, token);
  return token;
}
