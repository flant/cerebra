import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { Overview } from "../api/types";

const IDLE_POLL_INTERVAL_MS = 10_000;
const ACTIVE_POLL_INTERVAL_MS = 1_500;
const ACTIVE_SHARD_STATES = new Set(["RELOCATING", "INITIALIZING"]);

function hasActiveTransfers(overview: Overview | null): boolean {
  if (!overview) return false;
  return overview.shards.some((s) => ACTIVE_SHARD_STATES.has(s.state));
}

export function useOverview(host: string | undefined) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Set on every successful poll: with an error beside it, the page knows its data is stale and how old.
  const [lastSuccessAt, setLastSuccessAt] = useState<number | null>(null);
  const refreshRef = useRef<(() => Promise<void>) | null>(null);
  const refresh = useCallback(() => refreshRef.current?.() ?? Promise.resolve(), []);

  useEffect(() => {
    if (!host) return;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let activeRequest: AbortController | undefined;

    function schedule(delay: number) {
      timeout = setTimeout(poll, delay);
    }

    async function poll() {
      if (!host) return;
      clearTimeout(timeout);
      activeRequest?.abort();
      const request = new AbortController();
      activeRequest = request;

      try {
        const data = await api.overview(host, request.signal);
        if (request.signal.aborted) return;
        setOverview(data);
        setError(null);
        setLastSuccessAt(Date.now());
        schedule(hasActiveTransfers(data) ? ACTIVE_POLL_INTERVAL_MS : IDLE_POLL_INTERVAL_MS);
      } catch (err) {
        if (request.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Could not load overview");
        schedule(IDLE_POLL_INTERVAL_MS);
      } finally {
        if (!request.signal.aborted) setLoading(false);
      }
    }

    refreshRef.current = poll;
    void poll();
    return () => {
      refreshRef.current = null;
      activeRequest?.abort();
      clearTimeout(timeout);
    };
  }, [host]);

  return { overview, loading, error, lastSuccessAt, refresh };
}
