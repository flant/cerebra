import { useEffect, useState } from "react";
import { api } from "../api/client";

interface SnapshotSizes {
  total: number;
  byIndex: Record<string, number>;
}

/**
 * Sizes are absent from the list response (only the heavier _status has them),
 * so a dialog fetches them lazily for its one snapshot. A running snapshot is
 * skipped: its size is still accumulating and would read misleadingly low.
 * Failure is silent, since size is a nice-to-have.
 */
export function useSnapshotSizes(host: string, repo: string, name: string, state: string): SnapshotSizes | null {
  const [sizes, setSizes] = useState<SnapshotSizes | null>(null);

  useEffect(() => {
    if (state === "IN_PROGRESS") return;
    let cancelled = false;
    api
      .snapshotStatus(host, repo, name)
      .then((res) => {
        if (cancelled) return;
        const s = res.snapshots?.[0];
        if (!s) return;
        const byIndex: Record<string, number> = {};
        for (const [indexName, index] of Object.entries(s.indices ?? {})) {
          const size = index.stats?.total?.size_in_bytes;
          if (size !== undefined) byIndex[indexName] = size;
        }
        setSizes({ total: s.stats?.total?.size_in_bytes ?? 0, byIndex });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [host, repo, name, state]);

  return sizes;
}
