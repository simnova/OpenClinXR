/**
 * Baseline row helpers and the SCC graph walk extracted from
 * architecture-rules `public-interfaces.ts` (RI11). Pure functions.
 */

/** One baseline row per line; blank lines and `#` comments are ignored. Sorted, deduped. */
export function parseBaselineRows(text: string): string[] {
  const rows = new Set<string>();
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    rows.add(trimmed);
  }
  return [...rows].sort((a, b) => Number(a > b) - Number(a < b));
}

export function formatBaselineRow(packageName: string, symbol: string): string {
  return `${packageName} | ${symbol}`;
}

/**
 * Exact-set drift between the current violation rows and their shrink-only baseline:
 * `added` rows fail because they are new, `stale` rows fail because the baseline entry
 * no longer violates and must be removed in the same change that fixed it.
 */
export function baselineDrift(
  current: readonly string[],
  baseline: readonly string[],
): { added: string[]; stale: string[] } {
  const currentSet = new Set(current);
  const baselineSet = new Set(baseline);
  return {
    added: [...currentSet].filter((row) => !baselineSet.has(row)).sort((a, b) => Number(a > b) - Number(a < b)),
    stale: [...baselineSet].filter((row) => !currentSet.has(row)).sort((a, b) => Number(a > b) - Number(a < b)),
  };
}

export function fileCycleKey(cycle: readonly string[]): string {
  return cycle.join(" | ");
}

/**
 * Strongly connected components (Kosaraju, iterative so deep graphs cannot overflow the
 * stack) of size > 1, plus singletons with a self-edge. Each component is sorted and the
 * list is sorted by first element, so the result is deterministic for a given graph.
 */
export function stronglyConnectedComponents(
  graph: ReadonlyMap<string, readonly string[] | ReadonlySet<string>>,
): string[][] {
  const neighbors = new Map<string, string[]>();
  const nodes = new Set<string>();
  for (const [node, targets] of graph) {
    nodes.add(node);
    const sorted = [...new Set(targets)].sort((a, b) => Number(a > b) - Number(a < b));
    neighbors.set(node, sorted);
    for (const target of sorted) nodes.add(target);
  }
  for (const node of nodes) if (!neighbors.has(node)) neighbors.set(node, []);

  const visited = new Set<string>();
  const order: string[] = [];
  for (const start of [...nodes].sort((a, b) => Number(a > b) - Number(a < b))) {
    if (visited.has(start)) continue;
    const stack: { node: string; index: number }[] = [{ node: start, index: 0 }];
    visited.add(start);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      if (frame === undefined) break;
      const targets = neighbors.get(frame.node) ?? [];
      if (frame.index < targets.length) {
        const next = targets[frame.index] ?? "";
        frame.index += 1;
        if (!visited.has(next)) {
          visited.add(next);
          stack.push({ node: next, index: 0 });
        }
      } else {
        order.push(frame.node);
        stack.pop();
      }
    }
  }

  const reverse = new Map<string, string[]>();
  for (const node of nodes) reverse.set(node, []);
  for (const [node, targets] of neighbors) {
    for (const target of targets) reverse.get(target)?.push(node);
  }
  for (const list of reverse.values()) list.sort((a, b) => Number(a > b) - Number(a < b));

  const assigned = new Set<string>();
  const components: string[][] = [];
  for (let i = order.length - 1; i >= 0; i -= 1) {
    const start = order[i] ?? "";
    if (assigned.has(start)) continue;
    const component: string[] = [];
    const stack = [start];
    assigned.add(start);
    while (stack.length > 0) {
      const node = stack.pop() ?? "";
      component.push(node);
      for (const next of reverse.get(node) ?? []) {
        if (!assigned.has(next)) {
          assigned.add(next);
          stack.push(next);
        }
      }
    }
    component.sort((a, b) => Number(a > b) - Number(a < b));
    const selfLoop = component.length === 1 && (neighbors.get(component[0] ?? "") ?? []).includes(component[0] ?? "");
    if (component.length > 1 || selfLoop) components.push(component);
  }
  return components.sort((a, b) => (a[0] ?? "").localeCompare(b[0] ?? ""));
}
