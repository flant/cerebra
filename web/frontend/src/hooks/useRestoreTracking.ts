import { useEffect, useEffectEvent, useRef, useState } from "react";
import { api, ApiRequestError } from "../api/client";
import type { RestoreProgress } from "../api/types";

const PROGRESS_INTERVAL_MS = 2_000;
const DISCOVERY_INTERVAL_MS = 30_000;
const START_GRACE_MS = 60_000;

function rejected(err: unknown): err is ApiRequestError {
  return err instanceof ApiRequestError && err.status >= 400 && err.status < 500;
}

// Repeated departures before the deadline share one lookup. A quiet page has no timer.
function useRestoreDiscovery(host: string | undefined, revision: number, onResult: (indices: string[]) => void) {
  const receive = useEffectEvent(onResult);
  const nextAllowed = useRef(0);
  const pending = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const controllerRef = useRef<AbortController | null>(null);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    nextAllowed.current = 0;
    pending.current = false;
    return () => {
      controller.abort();
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
      pending.current = false;
    };
  }, [host]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!host || !controller || controller.signal.aborted || pending.current) return;
    const { signal } = controller;
    pending.current = true;

    async function discover(cluster: string) {
      timerRef.current = undefined;
      if (signal.aborted) return;
      nextAllowed.current = Date.now() + DISCOVERY_INTERVAL_MS;
      try {
        const indices = await api.activeRestores(cluster, signal);
        if (signal.aborted) return;
        pending.current = false;
        setError(undefined);
        receive(indices);
      } catch (err) {
        if (signal.aborted) return;
        if (rejected(err)) {
          pending.current = false;
          setError("Could not list active restores.");
          return;
        }
        setError("Could not refresh active restores. Retrying…");
        timerRef.current = setTimeout(discover, DISCOVERY_INTERVAL_MS, cluster);
      }
    }

    const delay = nextAllowed.current - Date.now();
    if (delay > 0) timerRef.current = setTimeout(discover, delay, host);
    else queueMicrotask(() => void discover(host));
  }, [host, revision]);

  return error;
}

type Totals = Pick<RestoreProgress, "bytesRecovered" | "bytesTotal">;

interface Target {
  index: string;
  // Only a restore submitted here has a known cancellation group.
  operation?: number;
  waitUntil?: number;
}

function progressByIndex(result: RestoreProgress) {
  const progress = new Map<string, Totals>();
  for (const shard of result.shards) {
    const totals = progress.get(shard.index) ?? { bytesRecovered: 0, bytesTotal: 0 };
    totals.bytesRecovered += shard.bytesRecovered;
    totals.bytesTotal += shard.bytesTotal;
    progress.set(shard.index, totals);
  }
  return progress;
}

interface Banner {
  indices: string[];
  active: string[];
  progress?: Totals;
}

function restoreBanners(tracked: Target[], progress: Map<string, Totals>) {
  const groups = new Map<string, Banner>();
  for (const { index, operation } of tracked) {
    const key = operation === undefined ? `index:${index}` : `restore:${operation}`;
    const group: Banner = groups.get(key) ?? { indices: [], active: [] };
    group.indices.push(index);
    const totals = progress.get(index);
    if (totals) {
      group.active.push(index);
      group.progress ??= { bytesRecovered: 0, bytesTotal: 0 };
      group.progress.bytesRecovered += totals.bytesRecovered;
      group.progress.bytesTotal += totals.bytesTotal;
    }
    groups.set(key, group);
  }
  return groups;
}

function useRestoreProgress(
  host: string | undefined,
  tracked: Target[],
  onProgress: (indices: string[], progress: Map<string, Totals>) => void,
) {
  const receive = useEffectEvent(onProgress);
  const [failure, setFailure] = useState<{ key: string; error: string | true }>();
  // Index names cannot contain commas. A refreshed list with the same names keeps its timer.
  const key = tracked.map(target => target.index).join(",");
  useEffect(() => {
    if (!host || !key) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    const indices = key.split(",");

    async function poll(cluster: string) {
      try {
        const result = await api.restoreProgress(cluster, indices, signal);
        if (signal.aborted) return;
        setFailure(undefined);
        receive(indices, progressByIndex(result));
      } catch (err) {
        if (signal.aborted) return;
        if (rejected(err)) {
          setFailure({ key, error: err.message || "Restore progress request was rejected." });
          return;
        }
        setFailure({ key, error: true });
      }
      timer = setTimeout(poll, PROGRESS_INTERVAL_MS, cluster);
    }

    void poll(host);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [host, key]);

  return failure?.key === key ? failure.error : undefined;
}

interface LocalTarget {
  operation: number;
  waitUntil?: number;
}

interface Tracking {
  tracked: Target[];
  // Keep the original operation and start grace window even when only some of its indices fit.
  local: Map<string, LocalTarget>;
  total: number;
  revision: number;
  progress: Map<string, Totals>;
}

function rediscover(state: Tracking, active: string[], limit: number, now: number): Tracking {
  const activeSet = new Set(active);
  const available = new Set(active);
  const local = new Map(state.local);
  const tracked = state.tracked
    .filter(({ index, waitUntil }) => activeSet.has(index) || (waitUntil !== undefined && now < waitUntil))
    .slice(0, limit);
  const progress = new Map<string, Totals>();
  for (const { index } of tracked) {
    const totals = state.progress.get(index);
    if (totals) progress.set(index, totals);
    available.add(index);
  }
  for (const [index, entry] of local) {
    if (activeSet.has(index)) {
      if (entry.waitUntil !== undefined) local.set(index, { operation: entry.operation });
      continue;
    }
    if (entry.waitUntil !== undefined && now < entry.waitUntil) available.add(index);
    else if (!available.has(index)) local.delete(index);
  }
  const total = available.size;
  for (const { index } of tracked) available.delete(index);
  for (const index of available) {
    if (tracked.length >= limit) break;
    const entry = local.get(index);
    tracked.push({
      index,
      operation: entry?.operation,
      waitUntil: !activeSet.has(index) && entry?.waitUntil !== undefined && now < entry.waitUntil ? entry.waitUntil : undefined,
    });
  }
  return { ...state, tracked, total, local, progress };
}

function removeTargets(state: Tracking, removed: Set<string>): Tracking {
  if (!removed.size) return state;
  const tracked = state.tracked.filter(target => !removed.has(target.index));
  const freed = state.tracked.length - tracked.length;
  if (!freed) return state;
  const local = new Map(state.local);
  const progress = new Map(state.progress);
  for (const index of removed) {
    local.delete(index);
    progress.delete(index);
  }
  return { tracked, local, progress, total: state.total - freed, revision: state.revision + 1 };
}

export function useRestoreTracking(host: string | undefined, limit: number) {
  const operation = useRef(0);
  const [state, setState] = useState<Tracking>(() => ({
    tracked: [], local: new Map(), total: 0, revision: 0, progress: new Map(),
  }));

  const discoveryError = useRestoreDiscovery(host, state.revision, indices => {
    const now = Date.now();
    setState(prev => rediscover(prev, indices, limit, now));
  });

  const activeTracked = state.tracked.slice(0, limit);
  const pollError = useRestoreProgress(host, activeTracked, (indices, progress) => {
    const now = Date.now();
    setState(prev => {
      const current = prev.tracked.slice(0, limit);
      // Discovery and progress can return in the same render. An older poll never decides a new target is done.
      if (indices.length !== current.length || indices.some((name, i) => name !== current[i].index)) return prev;
      const removed = new Set<string>();
      let local = prev.local;
      const tracked = current.map(target => {
        if (progress.has(target.index)) {
          const entry = local.get(target.index);
          if (entry?.waitUntil !== undefined) {
            if (local === prev.local) local = new Map(prev.local);
            local.set(target.index, { operation: entry.operation });
          }
          return target.waitUntil ? { ...target, waitUntil: undefined } : target;
        }
        // A newly accepted restore may not have created its targets yet.
        if (!target.waitUntil || now >= target.waitUntil) removed.add(target.index);
        return target;
      });
      return removeTargets({ ...prev, tracked, local, progress }, removed);
    });
  });

  function start(indices: string[]) {
    const id = ++operation.current;
    const waitUntil = Date.now() + START_GRACE_MS;
    setState(prev => {
      const local = new Map(prev.local);
      const names = new Set(indices);
      const tracked = prev.tracked.map(target => {
        if (!names.delete(target.index)) return target;
        local.set(target.index, { operation: id, waitUntil: target.waitUntil });
        return { ...target, operation: id };
      });
      for (const index of names) {
        local.set(index, { operation: id, waitUntil });
        if (tracked.length < limit) tracked.push({ index, operation: id, waitUntil });
      }
      return { ...prev, tracked, local, total: prev.total + names.size };
    });
  }

  return {
    start,
    cancelled: (deleted: Set<string>) => setState(prev => removeTargets(prev, deleted)),
    discoveryError,
    pollError,
    total: state.total,
    count: activeTracked.length,
    indices: activeTracked.map(target => target.index),
    banners: restoreBanners(activeTracked, state.progress),
  };
}
