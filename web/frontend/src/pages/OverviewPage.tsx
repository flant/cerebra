import { useCallback, useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../api/client";
import type { ShardInfo } from "../api/types";
import { ClusterHealthSummary } from "../components/ClusterHealthSummary";
import { OverviewSkeleton } from "../components/OverviewSkeleton";
import { ShardBoard } from "../components/ShardBoard";
import { StaleBanner, UnavailableOverviewDetails } from "../components/StaleBanner";
import { Toast } from "../components/Toast";
import { OverviewShardsContext } from "../hooks/overviewShardsContext";
import { useOverview } from "../hooks/useOverview";

export function OverviewPage() {
  const { host } = useParams<{ host: string }>();
  const { overview, loading, error, lastSuccessAt, refresh } = useOverview(host);
  const [toast, setToast] = useState<string | null>(null);
  const [recoveryEpoch, setRecoveryEpoch] = useState(0);
  const [sortByDiskSignal, setSortByDiskSignal] = useState(0);

  const withRefresh = useCallback(
    (fn: () => Promise<unknown>) => {
      fn()
        .then(() => refresh())
        .catch((err) => setToast(err.message));
    },
    [refresh],
  );

  const handleRelocate = useCallback(
    (shard: ShardInfo, toNode: string): void => {
      if (!host) return;
      withRefresh(() =>
        api.relocateShard(host, { index: shard.index, shard: shard.shard, from: shard.node, to: toNode }),
      );
    },
    [host, withRefresh],
  );

  if (!host) return null;
  if (loading && !overview) return <OverviewSkeleton />;
  if (error && !overview) return <p>Failed to load overview: {error}</p>;
  if (!overview) return null;

  return (
    <OverviewShardsContext.Provider value={overview.shards}>
      <div>
        {error && lastSuccessAt !== null && <StaleBanner lastSuccessAt={lastSuccessAt} error={error} />}
        <UnavailableOverviewDetails fields={overview.unavailable} />
        <ClusterHealthSummary
          host={host}
          health={overview.health}
          indices={overview.indices}
          nodes={overview.nodes}
          onRetryFailedAllocations={() => withRefresh(() => api.retryFailedAllocations(host))}
          onSortNodesByDisk={() => setSortByDiskSignal((n) => n + 1)}
        />
        <ShardBoard
          host={host}
          sortByDiskSignal={sortByDiskSignal}
          health={overview.health}
          nodes={overview.nodes}
          indices={overview.indices}
          shards={overview.shards}
          snapshotCache={overview.snapshotCache}
          onRefreshSnapshotCache={() =>
            api
              .refreshSnapshotCache(host)
              .then(() => refresh())
              .catch((err) => setToast(err.message))
          }
          onRelocate={handleRelocate}
          onCloseIndex={(index) => withRefresh(() => api.closeIndex(host, index))}
          onOpenIndex={(index) => withRefresh(() => api.openIndex(host, index))}
          onDeleteIndex={async (index, overrideMissingSnapshot) => {
            await api.deleteIndex(host, index, overrideMissingSnapshot);
            void refresh();
          }}
          onRefreshIndex={(index) => withRefresh(() => api.refreshIndex(host, index))}
          onFlushIndex={(index) => withRefresh(() => api.flushIndex(host, index))}
          onForceMergeIndex={(index) => withRefresh(() => api.forceMergeIndex(host, index))}
          onClearCacheIndex={(index) => withRefresh(() => api.clearIndexCache(host, index))}
          recoveryEpoch={recoveryEpoch}
          onRecoverUnassigned={(revision, index) =>
            withRefresh(() =>
              api.recoverUnassigned(host, revision, index).finally(() => setRecoveryEpoch((n) => n + 1)),
            )
          }
          onShardCancelled={refresh}
        />

        {toast && <Toast message={toast} onDismiss={() => setToast(null)} />}
      </div>
    </OverviewShardsContext.Provider>
  );
}
