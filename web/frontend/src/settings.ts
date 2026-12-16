import type { Change } from "./components/PendingChanges";

/**
 * Buckets keys by one dotted segment. Cluster keys group on their first
 * (`cluster.routing…` → `cluster`), index keys on their second, since the
 * shared `index.` prefix would otherwise put every row in one group. A key
 * with nothing after that segment falls to "general", since grouping
 * `index.uuid` under `uuid` would make a group of one named after the leaf.
 */
export function groupKeysBySegment(keys: string[], segment: number): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const key of keys) {
    const parts = key.split(".");
    const groupName = parts.length > segment + 1 ? parts[segment] : "general";
    const group = groups.get(groupName) ?? [];
    group.push(key);
    groups.set(groupName, group);
  }
  return groups;
}

export function filterKeys(keys: string[], filter: string): string[] {
  const needle = filter.trim().toLowerCase();
  return needle ? keys.filter((key) => key.toLowerCase().includes(needle)) : keys;
}

/**
 * Diffs edits against their baseline. `baselineFor` returns undefined for a
 * key with no baseline at all, which still counts as a change — that's how a
 * setting with no value yet gets saved.
 */
export function diffEdits(
  edited: Record<string, string>,
  baselineFor: (key: string) => string | undefined,
): Change[] {
  const changes: Change[] = [];
  for (const key of Object.keys(edited)) {
    const baseline = baselineFor(key);
    if (edited[key] !== baseline) {
      changes.push({ path: key, oldValue: baseline, newValue: edited[key] });
    }
  }
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}
