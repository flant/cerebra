import { useCallback, useState } from "react";

/** Node columns are keyed by node name, so the map is capped: departed nodes
 *  would otherwise pile up in it forever. */
const MAX_ENTRIES = 200;

export type ColumnOverrides = Readonly<Record<string, number>>;

export function clampColumn(width: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, width)));
}

function load(storageKey: string): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey) ?? "{}") as unknown;
    if (!raw || typeof raw !== "object") return {};
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof value === "number" && Number.isFinite(value) && value > 0) out[key] = Math.round(value);
    }
    return out;
  } catch {
    return {};
  }
}

function save(storageKey: string, overrides: Record<string, number>) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(overrides));
  } catch {
    // Private mode or quota exhausted: persistence fails silently
  }
}

/**
 * Column widths the operator dragged in one table, kept per browser under
 * `storageKey`. A column without an entry keeps its table's default width;
 * `commit(key, null)` brings it back to that default.
 */
export function useColumnOverrides(storageKey: string) {
  const [overrides, setOverrides] = useState<Record<string, number>>(() => load(storageKey));

  const commit = useCallback(
    (key: string, width: number | null) => {
      setOverrides((prev) => {
        const next = { ...prev };
        // Re-insert at the end so the cap drops the oldest entries
        delete next[key];
        if (width !== null) next[key] = Math.round(width);
        const keys = Object.keys(next);
        for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) delete next[stale];
        save(storageKey, next);
        return next;
      });
    },
    [storageKey],
  );

  const reset = useCallback(() => {
    setOverrides({});
    save(storageKey, {});
  }, [storageKey]);

  return { overrides: overrides as ColumnOverrides, commit, reset };
}
