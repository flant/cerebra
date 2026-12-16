import { Fragment, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useParams } from "react-router-dom";
import { api } from "../api/client";
import type {
  ActiveSnapshot,
  CreateSnapshotRequest,
  RestoreSnapshotRequest,
  RestoreProgress,
  SnapshotInfo,
  SnapshotRateSetting,
  SnapshotRepository,
} from "../api/types";
import { CreateSnapshotModal } from "../components/CreateSnapshotModal";
import { RestoreSnapshotModal } from "../components/RestoreSnapshotModal";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { SortableHeader as SharedSortableHeader } from "../components/SortableHeader";
import { ProgressBar } from "../components/ProgressBar";
import { SnapshotDetailModal } from "../components/SnapshotDetailModal";
import { SnapshotStateBadge } from "../components/SnapshotStateBadge";
import { SnapshotsTableSkeleton } from "../components/SnapshotsTableSkeleton";
import { Toast } from "../components/Toast";
import { SnapshotSettingsModal } from "../components/SnapshotSettingsModal";
import { TruncatedName } from "../components/TruncatedName";
import { ColumnResizer } from "../components/ColumnResizer";
import { useColumnOverrides } from "../hooks/useColumnOverrides";
import { useMe } from "../hooks/useMeContext";
import { useRestoreTracking } from "../hooks/useRestoreTracking";
import { useOverview } from "../hooks/useOverview";
import { useMinWidth, useViewportClass } from "../styles/breakpoints";
import { compareNames, formatBytesShort, formatDuration, formatRefreshedAt, formatTimestamp, isoUtc, msSinceRefresh, restoreBlockReason, snapshotTone } from "../format";
import styles from "./SnapshotsPage.module.css";

// Fallbacks for server-configured intervals and tracking limits (from /api/me, configured in config.yaml).
const FALLBACK_LIST_POLL_MS = 5 * 60_000;
const FALLBACK_PROGRESS_POLL_MS = 15_000;
const FALLBACK_RESTORE_PROGRESS_LIMIT = 32;

// Client-side pagination only (~1500 snapshots per repo too many to render every poll).
const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];
const DEFAULT_PAGE_SIZE = 25;

// Finished and Version hide before name squeezes (page cap 1700px); JS-driven so progress row spans real columns.
const SECONDARY_COLUMNS_MIN_PX = 1560;

type StateFilter = "all" | "failed" | "partial" | "in_progress";

const STATE_FILTERS: { key: StateFilter; label: string; state?: string }[] = [
  { key: "all", label: "All" },
  { key: "failed", label: "Failed", state: "FAILED" },
  { key: "partial", label: "Partial", state: "PARTIAL" },
  { key: "in_progress", label: "In progress", state: "IN_PROGRESS" },
];

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: "startTime", label: "Started" },
  { key: "name", label: "Name" },
  { key: "state", label: "State" },
  { key: "indices", label: "Indices" },
  { key: "shards", label: "Shards" },
  { key: "size", label: "Size" },
  { key: "duration", label: "Duration" },
];

type SortKey =
  | "name"
  | "state"
  | "indices"
  | "shards"
  | "size"
  | "startTime"
  | "endTime"
  | "duration"
  | "version";

function sortValue(snapshot: SnapshotInfo, key: SortKey): number | string {
  switch (key) {
    case "name":
      return snapshot.name;
    case "state":
      return snapshot.state;
    case "indices":
      return snapshot.indices.length;
    case "shards":
      return snapshot.shardsTotal;
    case "size":
      // Unsized snapshots sort first (avoid NaN).
      return snapshot.totalBytes ?? -1;
    case "startTime":
      return snapshot.startTime ? new Date(snapshot.startTime).getTime() : 0;
    case "endTime":
      return snapshot.endTime ? new Date(snapshot.endTime).getTime() : 0;
    case "duration":
      return snapshot.durationMillis;
    case "version":
      return snapshot.version ?? "";
    default:
      const exhaustive: never = key;
      return exhaustive;
  }
}

// Cluster-wide poll returns all running snapshots at once, not per-snapshot.
function hasProgress(active: ActiveSnapshot | undefined): active is ActiveSnapshot {
  return active !== undefined && active.bytesTotal > 0;
}

function SnapshotProgress({ active }: { active: ActiveSnapshot }) {
  // Track bytes, not shards (shards flip 0→1 only at finish, so single-shard stuck at 0%).
  const percent = (active.bytesDone / active.bytesTotal) * 100;
  return (
    <ProgressBar
      percent={percent}
      detail={`${formatBytesShort(active.bytesDone)} / ${formatBytesShort(active.bytesTotal)} · ${active.shardsDone}/${active.shardsTotal} shards`}
    />
  );
}

function RestoreBanner({ indices, progress, error, onCancel }: {
  indices: string[];
  progress?: Pick<RestoreProgress, "bytesRecovered" | "bytesTotal">;
  error?: string | boolean;
  onCancel?: () => void;
}) {
  return (
    <div className={styles.restoreBanner}>
      <div className={styles.restoreBannerHeader}>
        <span style={{ overflowWrap: "anywhere" }}>
          Restoring {indices.length === 1 ? indices[0] : `${indices.length} indices`}
        </span>
        {onCancel && (
          <button
            type="button"
            className={styles.restoreBannerCancel}
            data-e2e="restore-cancel"
            data-tooltip="Deletes the restored indices - the only way to stop a restore"
            onClick={onCancel}
          >
            Cancel restore
          </button>
        )}
      </div>
      {typeof error === "string" ? (
        <div className={styles.restoreBannerNote} role="alert">{error}</div>
      ) : error ? (
        <div className={styles.restoreBannerNote}>Recovery progress unavailable. Retrying…</div>
      ) : progress ? (
        <ProgressBar
          percent={progress.bytesTotal > 0 ? 100 * progress.bytesRecovered / progress.bytesTotal : 0}
          detail={`${formatBytesShort(progress.bytesRecovered)} / ${formatBytesShort(progress.bytesTotal)}`}
        />
      ) : (
        <div className={styles.restoreBannerNote}>Waiting for recovery to start…</div>
      )}
    </div>
  );
}

// Column ids for the dragged widths. Snapshot takes what the others leave
// until it is dragged itself; Actions keeps the width of its buttons.
type SnapshotColumn = "name" | "state" | "indices" | "shards" | "size" | "started" | "ended" | "duration" | "version";
const COLUMNS_KEY = "cerebra.snapshotsTable.columns.v1";
const COLUMN_WIDTHS: Record<Exclude<SnapshotColumn, "name">, number> = {
  state: 150,
  indices: 104,
  shards: 184,
  size: 84,
  started: 184,
  ended: 184,
  duration: 112,
  version: 104,
};
const ACTIONS_WIDTH = 146;
const COLUMN_LIMITS: Record<SnapshotColumn, readonly [number, number]> = {
  name: [160, 900],
  state: [96, 320],
  indices: [56, 240],
  shards: [96, 400],
  size: [64, 240],
  started: [120, 400],
  ended: [120, 400],
  duration: [72, 240],
  version: [64, 240],
};

const sortClasses = {
  numeric: styles.numeric,
  sortButton: styles.sortButton,
  sortArrow: styles.sortArrow,
  sortArrowActive: styles.sortArrowActive,
};

function SortableHeader(props: Omit<ComponentProps<typeof SharedSortableHeader<SortKey>>, "classes">) {
  return <SharedSortableHeader {...props} classes={sortClasses} />;
}

export function SnapshotsPage() {
  const { host } = useParams<{ host: string }>();
  const { can, me } = useMe();
  const canReadCluster = can("cluster:read");
  const { overview } = useOverview(canReadCluster ? host : undefined);
  const listPollMs = (me?.polling?.snapshotListSeconds ?? 0) * 1000 || FALLBACK_LIST_POLL_MS;
  const progressPollMs = (me?.polling?.snapshotProgressSeconds ?? 0) * 1000 || FALLBACK_PROGRESS_POLL_MS;
  const restoreProgressLimit = me?.polling?.restoreProgressLimit || FALLBACK_RESTORE_PROGRESS_LIMIT;
  const canWrite = can("snapshot:write");
  const canDelete = can("snapshot:delete");

  const [repositories, setRepositories] = useState<SnapshotRepository[]>([]);
  const [selectedRepo, setSelectedRepo] = useState<string>("");
  const [snapshots, setSnapshots] = useState<SnapshotInfo[]>([]);
  const [viewing, setViewing] = useState<SnapshotInfo | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [restoring, setRestoring] = useState<SnapshotInfo | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [clusterRateSettings, setClusterRateSettings] = useState<SnapshotRateSetting[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<SnapshotInfo | null>(null);
  const [cancelRestoreTarget, setCancelRestoreTarget] = useState<string[] | null>(null);
  const [cancellingRestore, setCancellingRestore] = useState(false);
  const [nameFilter, setNameFilter] = useState("");
  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const [sortKey, setSortKey] = useState<SortKey>("startTime");
  const [ascending, setAscending] = useState(false);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  // Below 1280px a table cannot hold the columns, so rows become cards.
  const viewportClass = useViewportClass();
  const asCards = viewportClass === "phone" || viewportClass === "tablet";
  const secondaryColumns = useMinWidth(SECONDARY_COLUMNS_MIN_PX);
  const columnCount = secondaryColumns ? 10 : 8;
  const { overrides: columnOverrides, commit: commitColumn } = useColumnOverrides(COLUMNS_KEY);
  const tableColumns: SnapshotColumn[] = [
    "name",
    "state",
    "indices",
    "shards",
    "size",
    "started",
    ...(secondaryColumns ? (["ended"] as const) : []),
    "duration",
    ...(secondaryColumns ? (["version"] as const) : []),
  ];
  const columnWidth = (column: SnapshotColumn): number | undefined =>
    columnOverrides[column] ?? (column === "name" ? undefined : COLUMN_WIDTHS[column]);
  const resizer = (column: SnapshotColumn, label: string) => (
    <ColumnResizer
      column={column}
      label={label}
      min={COLUMN_LIMITS[column][0]}
      max={COLUMN_LIMITS[column][1]}
      width={columnWidth(column)}
      onCommit={commitColumn}
    />
  );
  const tracking = useRestoreTracking(me ? host : undefined, restoreProgressLimit);

  // Progress for whatever is running right now, keyed by name when rendering.
  const [activeByName, setActiveByName] = useState(() => new Map<string, ActiveSnapshot>());
  const [refreshingCache, setRefreshingCache] = useState(false);

  const loadRef = useRef<((recheck?: boolean) => Promise<void>) | null>(null);
  const refresh = useCallback(() => { void loadRef.current?.(); }, []);

  useEffect(() => {
    if (!host) return;
    let cancelled = false;
    api
      .listSnapshotRepositories(host)
      .then((repos) => {
        if (cancelled) return;
        setRepositories(repos);
        setSelectedRepo((prev) => prev || repos[0]?.name || "");
        if (repos.length === 0) setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err.message);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [host]);

  // The initial repository request already loads repository settings. Keep
  // rate reads independent and discard an older response after a save.
  const initialRates = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!host) return;
    const request = new AbortController();
    initialRates.current = request;
    api.getSnapshotRateSettings(host, request.signal).then(settings => {
      if (!request.signal.aborted) setClusterRateSettings(settings);
    }).catch(() => {
      // Rate settings are optional for browsing snapshots.
    });
    return () => request.abort();
  }, [host]);

  async function reloadSettings() {
    if (!host) return;
    initialRates.current?.abort();
    const [repos, rates] = await Promise.allSettled([
      api.listSnapshotRepositories(host),
      api.getSnapshotRateSettings(host),
    ]);
    if (repos.status === "fulfilled") setRepositories(repos.value);
    if (rates.status === "fulfilled") setClusterRateSettings(rates.value);
  }

  // The list is served from the server's cache, so polling it faster than
  // that cache refreshes would only re-fetch the same bytes. Progress for a
  // running snapshot comes from the separate, much cheaper poll below.
  useEffect(() => {
    if (!host || !selectedRepo) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active: AbortController | undefined;

    async function load(recheck = false) {
      if (!host) return;
      // Manual refresh and progress completion can supersede an in-flight poll.
      clearTimeout(timer);
      active?.abort();
      const request = new AbortController();
      active = request;
      try {
        const list = await api.listSnapshots(host, selectedRepo, request.signal, recheck);
        if (request.signal.aborted) return;
        setSnapshots(list);
        // Follow the same snapshot in the open dialog, even if a name gets reused.
        setViewing(current => current && (
          list.find(s => s.name === current.name && s.uuid === current.uuid) ?? null
        ));
        setError(null);
      } catch (err) {
        if (!request.signal.aborted) setError(err instanceof Error ? err.message : "Could not load snapshots.");
      } finally {
        if (!request.signal.aborted) {
          setLoading(false);
          timer = setTimeout(load, listPollMs);
        }
      }
    }
    loadRef.current = load;

    setLoading(true);
    void load();

    return () => {
      loadRef.current = null;
      active?.abort();
      clearTimeout(timer);
    };
  }, [host, selectedRepo, listPollMs]);

  const running = useMemo(() => snapshots.filter((s) => s.state === "IN_PROGRESS"), [snapshots]);
  const anyInProgress = running.length > 0;

  // Compare each poll with the latest listing without restarting the timer on every reload.
  const updateProgress = useEffectEvent(async (list: ActiveSnapshot[]) => {
    const active = new Map<string, ActiveSnapshot>();
    for (const item of list) {
      if (item.repository === selectedRepo) active.set(item.name, item);
    }
    let recheck = false;
    for (const snapshot of running) {
      const match = active.get(snapshot.name);
      if (!match || (match.uuid && snapshot.uuid && match.uuid !== snapshot.uuid)) {
        active.delete(snapshot.name);
        recheck = true;
      }
    }
    setActiveByName(active);
    // A missing progress entry can mean success, failure or deletion.
    if (recheck) await loadRef.current?.(true);
  });

  useEffect(() => {
    if (!host || !anyInProgress) {
      setActiveByName(new Map());
      return;
    }
    let cancelled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;

    async function poll(cluster: string) {
      try {
        const list = await api.activeSnapshots(cluster);
        if (!cancelled) await updateProgress(list);
      } catch {
        // Keep the list available when progress temporarily fails.
      }
      // A repository can still report IN_PROGRESS after the active list changes.
      if (!cancelled) timeout = setTimeout(poll, progressPollMs, cluster);
    }
    void poll(host);

    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [host, selectedRepo, anyInProgress, progressPollMs]);

  // Forces the server's snapshot cache to re-list, then re-reads it. Without
  // the first step the list would just be re-served from the same cache.
  const refreshCache = useCallback(() => {
    if (!host) return;
    setRefreshingCache(true);
    api
      .refreshSnapshotCache(host)
      .then(() => refresh())
      .catch((err) => setError(err.message))
      .finally(() => setRefreshingCache(false));
  }, [host, refresh]);

  const cacheAge = overview?.snapshotCache
    ? formatRefreshedAt(overview.snapshotCache.refreshedAt)
    : "";

  // Two missed refresh cycles, not one — a single slow tick isn't a problem.
  const cacheStale = (() => {
    if (!overview?.snapshotCache) return false;
    const age = msSinceRefresh(overview.snapshotCache.refreshedAt);
    return age !== null && age > listPollMs * 2;
  })();

  const indexNames = useMemo(
    () => (overview?.indices ?? []).map((i) => i.name).sort((a, b) => compareNames(a, b)),
    [overview],
  );
  const repo = repositories.find((r) => r.name === selectedRepo);

  const visibleSnapshots = useMemo(() => {
    const needle = nameFilter.trim().toLowerCase();
    const wanted = STATE_FILTERS.find((f) => f.key === stateFilter)?.state;
    const filtered = snapshots.filter(
      (s) => (!wanted || s.state === wanted) && (!needle || s.name.toLowerCase().includes(needle)),
    );
    const copy = [...filtered];
    copy.sort((a, b) => {
      const av = sortValue(a, sortKey);
      const bv = sortValue(b, sortKey);
      const cmp =
        typeof av === "string" && typeof bv === "string"
          ? compareNames(av, bv)
          : Number(av) - Number(bv);
      return (ascending ? cmp : -cmp) || compareNames(a.name, b.name);
    });
    return copy;
  }, [snapshots, nameFilter, stateFilter, sortKey, ascending]);

  const stateCounts = useMemo(() => {
    const counts: Record<StateFilter, number> = { all: snapshots.length, failed: 0, partial: 0, in_progress: 0 };
    for (const f of STATE_FILTERS) {
      if (f.state) counts[f.key] = snapshots.filter((s) => s.state === f.state).length;
    }
    return counts;
  }, [snapshots]);

  // hasSnapshot means held by a SUCCESS snapshot in some repository.
  const uncoveredIndices = useMemo(
    () => (overview?.indices ?? []).filter((i) => !i.name.startsWith(".") && !i.hasSnapshot).length,
    [overview],
  );
  const userIndexCount = useMemo(
    () => (overview?.indices ?? []).filter((i) => !i.name.startsWith(".")).length,
    [overview],
  );

  // Only the slicing happens here — sort and filter act on the whole list
  // above, not just the page on screen.
  useEffect(() => {
    setPage(0);
  }, [nameFilter, stateFilter, sortKey, ascending, selectedRepo, pageSize]);

  const pageCount = Math.max(1, Math.ceil(visibleSnapshots.length / pageSize));
  // Clamped rather than reset to 0: a poll that shrinks the list shouldn't
  // throw an operator back to the start, only to the last page that remains.
  const clampedPage = Math.min(page, pageCount - 1);

  useEffect(() => {
    if (page !== clampedPage) setPage(clampedPage);
  }, [page, clampedPage]);

  const pagedSnapshots = useMemo(
    () => visibleSnapshots.slice(clampedPage * pageSize, (clampedPage + 1) * pageSize),
    [visibleSnapshots, clampedPage, pageSize],
  );

  function toggleSort(key: SortKey): void {
    if (key === sortKey) {
      setAscending((prev) => !prev);
    } else {
      setSortKey(key);
      setAscending(true);
    }
  }

  function runAction(action: () => Promise<unknown>, done?: () => void): void {
    setBusy(true);
    action()
      .then(() => {
        done?.();
        refresh();
      })
      .catch((err) => setToast(err.message))
      .finally(() => setBusy(false));
  }

  function handleCreate(name: string, body: CreateSnapshotRequest): void {
    if (!host) return;
    runAction(() => api.createSnapshot(host, selectedRepo, name, body), () => setShowCreate(false));
  }

  function handleRestore(body: RestoreSnapshotRequest): void {
    if (!host || !restoring || busy) return;
    const name = restoring.name;
    runAction(async () => {
      const { restoredIndexNames } = await api.restoreSnapshot(host, selectedRepo, name, body);
      setRestoring(null);
      if (!restoredIndexNames?.length) return;
      tracking.start(restoredIndexNames);
    });
  }

  function handleDelete(snapshot: SnapshotInfo): void {
    setConfirmDelete(snapshot);
  }

  async function handleCancelRestore(): Promise<void> {
    if (!host || !cancelRestoreTarget) return;
    const indices = cancelRestoreTarget;
    setCancellingRestore(true);
    const deleted = new Set<string>();
    const failures: string[] = [];
    try {
      for (let offset = 0; offset < indices.length; offset += 4) {
        const batch = indices.slice(offset, offset + 4);
        const results = await Promise.allSettled(batch.map(index => api.cancelRestore(host, index)));
        results.forEach((result, i) => {
          if (result.status === "fulfilled") deleted.add(batch[i]);
          else failures.push(`${batch[i]} (${result.reason instanceof Error ? result.reason.message : "request failed"})`);
        });
      }
      tracking.cancelled(deleted);
      if (failures.length) setToast(`Cancelled ${deleted.size} of ${indices.length}. Failed to cancel ${failures.join(", ")}`);
    } finally {
      setCancelRestoreTarget(null);
      setCancellingRestore(false);
    }
  }

  function nameButton(snapshot: SnapshotInfo): ReactNode {
    return (
      <button
        type="button"
        className={styles.snapshotName}
        onClick={() => setViewing(snapshot)}
        data-tooltip="Show details"
      >
        <TruncatedName name={snapshot.name} />
      </button>
    );
  }

  // Delete is a destructive outline, 12px from Restore, so the two are not
  // mistaken for each other.
  function rowActions(snapshot: SnapshotInfo): ReactNode {
    const block = restoreBlockReason(snapshot, canWrite);
    return (
      <div className={styles.rowActions}>
        <button
          type="button"
          className={styles.rowActionButton}
          disabled={busy || block !== undefined}
          data-tooltip={block}
          data-tooltip-align="end"
          onClick={() => setRestoring(snapshot)}
        >
          Restore
        </button>
        <button
          type="button"
          className={`${styles.rowActionButton} ${styles.rowActionDanger}`}
          disabled={busy || !canDelete}
          data-tooltip={canDelete ? undefined : "Requires the snapshot:delete permission"}
          data-tooltip-align="end"
          onClick={() => handleDelete(snapshot)}
        >
          Delete
        </button>
      </div>
    );
  }

  function shardsText(snapshot: SnapshotInfo): ReactNode {
    return (
      <>
        {snapshot.shardsSuccessful}/{snapshot.shardsTotal}
        {snapshot.shardsFailed > 0 && (
          <span className={`${styles.shardsFailed} ${styles[snapshotTone(snapshot.state)]}`}>
            {" "}
            ({snapshot.shardsFailed} failed)
          </span>
        )}
      </>
    );
  }

  const sizeText = (snapshot: SnapshotInfo) =>
    snapshot.totalBytes !== undefined ? formatBytesShort(snapshot.totalBytes) : "—";
  const durationText = (snapshot: SnapshotInfo) =>
    snapshot.state === "IN_PROGRESS" ? "running" : formatDuration(snapshot.durationMillis);

  function snapshotCard(snapshot: SnapshotInfo): ReactNode {
    const active = snapshot.state === "IN_PROGRESS" ? activeByName.get(snapshot.name) : undefined;
    const fact = (label: string, value: ReactNode, extra?: { tooltip?: string }) => (
      <div className={styles.fact}>
        <dt>{label}</dt>
        <dd data-nowrap="" data-tooltip={extra?.tooltip}>
          {value}
        </dd>
      </div>
    );
    return (
      <li key={snapshot.name} className={styles.snapshotCard} data-e2e="snapshot-row" data-state={snapshot.state.toLowerCase()}>
        <div className={styles.cardHead}>
          {nameButton(snapshot)}
          {rowActions(snapshot)}
        </div>
        <dl className={styles.facts}>
          {fact("State", <SnapshotStateBadge state={snapshot.state} />)}
          {fact("Indices", snapshot.indices.length)}
          {fact("Started", formatTimestamp(snapshot.startTime), { tooltip: isoUtc(snapshot.startTime) })}
          {fact("Duration", durationText(snapshot))}
          {fact("Shards", shardsText(snapshot))}
          {fact("Size", sizeText(snapshot))}
        </dl>
        {hasProgress(active) && (
          <div className={styles.cardProgress} data-nowrap="">
            <SnapshotProgress active={active} />
          </div>
        )}
      </li>
    );
  }

  if (!host) return null;
  if (loading && snapshots.length === 0 && repositories.length === 0 && !error) return <SnapshotsTableSkeleton />;
  const emptyListMessage = loading ? "Loading snapshots…" : error ? "Snapshot list unavailable." : "This repository holds no snapshots yet.";

  if (repositories.length === 0) {
    return (
      <div className={styles.empty}>
        <p>No snapshot repositories are registered on this cluster.</p>
        <p className={styles.emptyHint}>
          Repositories are managed outside Cerebra — register one with{" "}
          <code>PUT _snapshot/&lt;name&gt;</code>, then it will appear here.
        </p>
        {error && <p className={styles.error}>{error}</p>}
      </div>
    );
  }

  return (
    <div>
      <div className={styles.toolbar}>
        <label className={styles.repoPicker}>
          Repository
          <select
            value={selectedRepo}
            disabled={busy}
            onChange={(e) => {
              // Never render actions for the previous repository under the new name.
              setSelectedRepo(e.target.value);
              setSnapshots([]);
              setLoading(true);
              setError(null);
              setViewing(null);
              setConfirmDelete(null);
              setRestoring(null);
              setShowCreate(false);
              setShowSettings(false);
              setNameFilter("");
              setStateFilter("all");
            }}
          >
            {repositories.map((r) => (
              <option key={r.name} value={r.name}>
                {r.name} ({r.type})
              </option>
            ))}
          </select>
        </label>
        <input
          type="text"
          className={styles.nameFilter}
          placeholder="Filter snapshots by name…"
          value={nameFilter}
          onChange={(e) => setNameFilter(e.target.value)}
        />
        <div className={styles.toolbarActions}>
          {/* Visible, not just the Refresh tooltip — a delete decision can rely on this. */}
          {cacheStale && <span className={styles.staleNotice}>Stale — last refreshed {cacheAge}</span>}
          {/* The list is served from a cache the server refreshes on a timer,
              so a snapshot taken elsewhere (another operator, an ISM policy)
              can be up to one interval old. This re-lists it now. */}
          <button
            type="button"
            className={styles.refreshButton}
            disabled={refreshingCache}
            onClick={canReadCluster ? refreshCache : refresh}
            data-tooltip={`Re-list snapshots now${
              cacheAge ? `\nLast refreshed ${cacheAge}.` : ""
            }`}
            data-tooltip-align="start"
          >
            {refreshingCache ? "Refreshing…" : "Refresh"}
          </button>
          <button
            type="button"
            className={styles.primaryButton}
            disabled={busy || !canWrite}
            data-tooltip={canWrite ? undefined : "Requires the snapshot:write permission"}
            data-tooltip-pos="below"
            data-tooltip-align="end"
            onClick={() => setShowCreate(true)}
          >
            Create snapshot
          </button>
        </div>
      </div>

      <div className={styles.repoMetaRow}>
        {repo?.settings?.bucket != null && (
          <span className={styles.repoDetail}>bucket: {String(repo.settings.bucket)}</span>
        )}
        {userIndexCount > 0 && (
          <span className={styles.coveragePill}>
            {userIndexCount - uncoveredIndices}/{userIndexCount} user indices backed up
          </span>
        )}
        {/* Not gated: the modal itself is read-only without the permission,
            and the settings are worth seeing either way. */}
        <button type="button" className={styles.settingsLink} onClick={() => setShowSettings(true)}>
          {canWrite ? "View & edit repository settings" : "View repository settings"}
        </button>
      </div>

      {error && <div className={styles.error}>{error}</div>}

      <div className={styles.filterChips} role="group" aria-label="Filter by state">
        {STATE_FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={styles.chip}
            data-e2e="snapshot-state-filter"
            data-state={f.key}
            aria-pressed={stateFilter === f.key}
            disabled={stateCounts[f.key] === 0 && stateFilter !== f.key}
            onClick={() => setStateFilter(f.key)}
          >
            {f.label} <span className={styles.chipCount}>{stateCounts[f.key]}</span>
          </button>
        ))}
        {uncoveredIndices > 0 && (
          <span
            className={styles.chipWarning}
            data-e2e="snapshot-uncovered-warning"
            data-tooltip="User indices held by no successful snapshot in any repository"
          >
            ! {uncoveredIndices} user {uncoveredIndices === 1 ? "index" : "indices"} not covered
          </span>
        )}
      </div>

      {asCards && (
        <div className={styles.cardSort}>
          <label className={styles.cardSortPicker}>
            Sort by
            <select value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)}>
              {SORT_OPTIONS.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={styles.pageButton}
            aria-label={ascending ? "Ascending, switch to descending" : "Descending, switch to ascending"}
            onClick={() => setAscending((prev) => !prev)}
          >
            {ascending ? "▲" : "▼"}
          </button>
        </div>
      )}

      {visibleSnapshots.length > 0 && (
        <div className={styles.pagination}>
          <span className={styles.pageInfo}>
            Snapshots {clampedPage * pageSize + 1}–
            {Math.min(visibleSnapshots.length, (clampedPage + 1) * pageSize)} of {visibleSnapshots.length}
          </span>
          <div className={styles.pageControls}>
            <label className={styles.pageSizePicker}>
              Per page
              <select value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>
                {PAGE_SIZE_OPTIONS.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </label>
            {pageCount > 1 && (
              <>
                <button
                  type="button"
                  className={styles.pageButton}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  disabled={clampedPage === 0}
                  aria-label="Previous page"
                >
                  ←
                </button>
                <button
                  type="button"
                  className={styles.pageButton}
                  onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                  disabled={clampedPage >= pageCount - 1}
                  aria-label="Next page"
                >
                  →
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {tracking.discoveryError && <div className={styles.restoreBanner} role="alert">{tracking.discoveryError}</div>}
      {tracking.total > tracking.count && (
        <div className={styles.restoreBanner} role="status">
          <div className={styles.restoreBannerHeader}>Restoring {tracking.total} {tracking.total === 1 ? "index" : "indices"}</div>
          <div className={styles.restoreBannerNote}>
            {tracking.count > 0 && `Showing progress for ${tracking.count} of ${tracking.total} indices. `}
            {tracking.count < restoreProgressLimit
              ? "Waiting for the next check for active restores."
              : "The list updates as restores finish."}
          </div>
        </div>
      )}
      {tracking.pollError ? (
        <RestoreBanner indices={tracking.indices} error={tracking.pollError} />
      ) : Array.from(tracking.banners, ([key, banner]) => (
        <RestoreBanner
          key={key}
          indices={banner.indices}
          progress={banner.progress}
          onCancel={can("index:delete") && banner.active.length ? () => setCancelRestoreTarget(banner.active) : undefined}
        />
      ))}

      {asCards ? (
        <>
          {snapshots.length === 0 && <div className={styles.emptyCard}>{emptyListMessage}</div>}
          {snapshots.length > 0 && visibleSnapshots.length === 0 && (
            <div className={styles.emptyCard}>No snapshots match the filters.</div>
          )}
          <ul className={styles.cardList}>{pagedSnapshots.map(snapshotCard)}</ul>
        </>
      ) : (
      <div className={styles.card}>
        <div className={styles.tableScroll}>
        <table
          className={styles.table}
          style={columnOverrides.name === undefined ? undefined : { width: 0 }}
        >
          <colgroup>
            {tableColumns.map((column) => {
              const width = columnWidth(column);
              return <col key={column} style={width === undefined ? undefined : { width }} />;
            })}
            <col style={{ width: ACTIONS_WIDTH }} />
          </colgroup>
          <thead>
            <tr>
              <SortableHeader label="Snapshot" sortBy="name" sortKey={sortKey} ascending={ascending} onToggle={toggleSort} className={styles.colName}>
                {resizer("name", "Snapshot")}
              </SortableHeader>
              <SortableHeader label="State" sortBy="state" sortKey={sortKey} ascending={ascending} onToggle={toggleSort} className={styles.colState}>
                {resizer("state", "State")}
              </SortableHeader>
              <SortableHeader label="Indices" sortBy="indices" sortKey={sortKey} ascending={ascending} onToggle={toggleSort} numeric className={styles.colIndices}>
                {resizer("indices", "Indices")}
              </SortableHeader>
              <SortableHeader label="Shards" sortBy="shards" sortKey={sortKey} ascending={ascending} onToggle={toggleSort} numeric className={styles.colShards}>
                {resizer("shards", "Shards")}
              </SortableHeader>
              <SortableHeader label="Size" sortBy="size" sortKey={sortKey} ascending={ascending} onToggle={toggleSort} numeric className={styles.colSize}>
                {resizer("size", "Size")}
              </SortableHeader>
              <SortableHeader label="Started" sortBy="startTime" sortKey={sortKey} ascending={ascending} onToggle={toggleSort} className={styles.colStarted}>
                {resizer("started", "Started")}
              </SortableHeader>
              {secondaryColumns && (
                <SortableHeader
                  label="Finished"
                  sortBy="endTime"
                  sortKey={sortKey}
                  ascending={ascending}
                  onToggle={toggleSort}
                  className={styles.colEnded}
                >
                  {resizer("ended", "Finished")}
                </SortableHeader>
              )}
              <SortableHeader
                label="Duration"
                sortBy="duration"
                sortKey={sortKey}
                ascending={ascending}
                onToggle={toggleSort}
                numeric
                className={styles.colDuration}
              >
                {resizer("duration", "Duration")}
              </SortableHeader>
              {secondaryColumns && (
                <SortableHeader
                  label="Version"
                  sortBy="version"
                  sortKey={sortKey}
                  ascending={ascending}
                  onToggle={toggleSort}
                  className={styles.colVersion}
                >
                  {resizer("version", "Version")}
                </SortableHeader>
              )}
              <th className={styles.colActions} aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {snapshots.length === 0 && (
              <tr>
                <td colSpan={columnCount} className={styles.emptyRow}>
                  {emptyListMessage}
                </td>
              </tr>
            )}
            {snapshots.length > 0 && visibleSnapshots.length === 0 && (
              <tr>
                <td colSpan={columnCount} className={styles.emptyRow}>
                  No snapshots match the filters.
                </td>
              </tr>
            )}
            {pagedSnapshots.map((snapshot) => {
              const inProgress = snapshot.state === "IN_PROGRESS";
              const active = inProgress ? activeByName.get(snapshot.name) : undefined;
              return (
                <Fragment key={snapshot.name}>
                  <tr data-e2e="snapshot-row" data-state={snapshot.state.toLowerCase()}>
                    <td>{nameButton(snapshot)}</td>
                    <td>
                      <SnapshotStateBadge state={snapshot.state} />
                    </td>
                    <td className={styles.numeric}>{snapshot.indices.length}</td>
                    <td className={styles.numeric} data-nowrap="">
                      {shardsText(snapshot)}
                    </td>
                    <td className={styles.numeric}>{sizeText(snapshot)}</td>
                    <td className={styles.timestamp} data-nowrap="" data-tooltip={isoUtc(snapshot.startTime)}>
                      {formatTimestamp(snapshot.startTime)}
                    </td>
                    {secondaryColumns && (
                      <td
                        className={styles.timestamp}
                        data-nowrap=""
                        data-tooltip={inProgress ? undefined : isoUtc(snapshot.endTime)}
                      >
                        {inProgress ? "running" : formatTimestamp(snapshot.endTime)}
                      </td>
                    )}
                    <td className={styles.numeric} data-nowrap="">
                      {durationText(snapshot)}
                    </td>
                    {secondaryColumns && <td className={styles.timestamp}>{snapshot.version ?? "—"}</td>}
                    <td className={styles.actionsCell}>{rowActions(snapshot)}</td>
                  </tr>
                  {hasProgress(active) && (
                    <tr className={styles.progressRow}>
                      <td colSpan={columnCount} data-nowrap="">
                        <SnapshotProgress active={active} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        </div>
      </div>
      )}

      {showCreate && (
        <CreateSnapshotModal
          indices={indexNames}
          existingSnapshotNames={snapshots.map((s) => s.name)}
          onCreate={handleCreate}
          onClose={() => setShowCreate(false)}
        />
      )}

      {confirmDelete && (
        <ConfirmDialog
          title="Delete snapshot"
          message={`"${confirmDelete.name}" will be removed from ${selectedRepo}. This cannot be undone.`}
          confirmLabel="Delete"
          danger
          busy={busy}
          confirmText={confirmDelete.name}
          onConfirm={() => {
            if (!host) return;
            const name = confirmDelete.name;
            setConfirmDelete(null);
            runAction(() => api.deleteSnapshot(host, selectedRepo, name));
          }}
          onCancel={() => setConfirmDelete(null)}
        />
      )}

      {cancelRestoreTarget && (
        <ConfirmDialog
          title="Cancel restore"
          message={
            cancelRestoreTarget.length === 1
              ? `"${cancelRestoreTarget[0]}" is still being restored. There is no way to stop a restore in progress other than deleting the index — it will need to be restored again from scratch if you need it.`
              : <>Stopping recovery deletes these indices. To recover them again, start another restore.
                  <ul>{cancelRestoreTarget.map(index => <li key={index}>{index}</li>)}</ul>
                </>
          }
          confirmLabel="Delete & cancel"
          danger
          busy={cancellingRestore}
          confirmText={
            cancelRestoreTarget.length === 1 ? cancelRestoreTarget[0] : `Delete ${cancelRestoreTarget.length} indices`
          }
          onConfirm={handleCancelRestore}
          onCancel={() => { if (!cancellingRestore) setCancelRestoreTarget(null); }}
        />
      )}

      {toast && <Toast message={toast} onDismiss={() => setToast(null)} />}

      {viewing && host && (
        <SnapshotDetailModal
          host={host}
          repo={selectedRepo}
          snapshot={viewing}
          existingIndices={indexNames}
          busy={busy}
          canRestore={canWrite}
          canDelete={canDelete}
          onDelete={() => {
            const snapshot = viewing;
            setViewing(null);
            handleDelete(snapshot);
          }}
          onRestore={() => {
            // Hand straight over to the restore dialog rather than making
            // the user close this one and find the row again.
            setRestoring(viewing);
            setViewing(null);
          }}
          onClose={() => setViewing(null)}
        />
      )}

      {showSettings && (
        <SnapshotSettingsModal
          host={host}
          repository={repo}
          clusterSettings={clusterRateSettings}
          onSaved={reloadSettings}
          onClose={() => setShowSettings(false)}
        />
      )}

      {restoring && (
        <RestoreSnapshotModal
          host={host}
          repo={selectedRepo}
          snapshot={restoring}
          busy={busy}
          progressLimit={restoreProgressLimit}
          trackedCount={tracking.count}
          existingIndices={indexNames}
          onRestore={handleRestore}
          onClose={() => setRestoring(null)}
        />
      )}
    </div>
  );
}
