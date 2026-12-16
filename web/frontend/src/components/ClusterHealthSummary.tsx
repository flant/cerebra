import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { ClusterHealth, IndexSummary, NodeSummary, UnassignedPrimaryShard } from "../api/types";
import { compactCount, formatBytesShort } from "../format";
import { useMe } from "../hooks/useMeContext";
import { useViewportClass } from "../styles/breakpoints";
import { ClusterSettingsModal } from "../pages/ClusterSettingsPage";
import { ConfirmDialog } from "./ConfirmDialog";
import { HealthBadge } from "./HealthBadge";
import styles from "./ClusterHealthSummary.module.css";

interface Props {
  host: string;
  health: ClusterHealth;
  indices: IndexSummary[];
  nodes: NodeSummary[];
  onRetryFailedAllocations: () => void;
  onSortNodesByDisk?: () => void;
}


// Relocating/initializing/unassigned/unreplicated are deliberately absent:
// they're zero on a healthy cluster, so ShardBoard reports them in its status
// row instead, and only when non-zero.
export function ClusterHealthSummary({
  host,
  health,
  indices,
  nodes,
  onRetryFailedAllocations,
  onSortNodesByDisk,
}: Props) {
  const navigate = useNavigate();
  const phone = useViewportClass() === "phone";
  const { can } = useMe();
  const [failedAllocations, setFailedAllocations] = useState<UnassignedPrimaryShard[]>([]);
  const [showRetryConfirm, setShowRetryConfirm] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailedAllocations([]);
    api
      .listFailedAllocations(host)
      .then((result) => {
        if (!cancelled) setFailedAllocations(result.shards ?? []);
      })
      .catch(() => {
        // Non-critical; button stays hidden if this fails.
      });
    return () => {
      cancelled = true;
    };
  }, [host]);

  // Computed from indices (not _cluster/health, which omits doc count and size).
  // docsCount is per-primary (unique docs); storeSizeBytes covers all copies (actual disk usage).
  const totals = useMemo(() => {
    let docs = 0;
    let bytes = 0;
    for (const index of indices) {
      docs += index.docsCount;
      bytes += index.storeSizeBytes;
    }
    return { docs, bytes };
  }, [indices]);

  // Average per-node percent (not total used/capacity) so a small node at watermark isn't diluted.
  // Capacity is total bytes: what an operator sees on the Nodes table.
  const diskTotals = useMemo(() => {
    if (nodes.length === 0) return null;
    let percentSum = 0;
    let capacityBytes = 0;
    for (const node of nodes) {
      percentSum += node.diskUsedPercent;
      capacityBytes += node.diskTotalBytes;
    }
    return { avgPercent: percentSum / nodes.length, capacityBytes };
  }, [nodes]);

  const diskAvgWarn = diskTotals != null && diskTotals.avgPercent >= health.diskWatermarkLowPercent;

  return (
    <div className={styles.card}>
      <div className={styles.identity}>
        <div className={styles.identityTop}>
          <HealthBadge status={health.status} size="large" />
          <span className={styles.clusterName} data-tooltip={health.clusterName}>
            {health.clusterName}
          </span>
        </div>
        <button type="button" className={styles.settingsLink} onClick={() => setShowSettings(true)}>
          View &amp; edit cluster settings →
        </button>
        {failedAllocations.length > 0 && (
          <button
            type="button"
            className={styles.retryButton}
            onClick={() => setShowRetryConfirm(true)}
            disabled={!can("cluster:settings:write")}
            data-tooltip={
              can("cluster:settings:write")
                ? "Let the allocator try these shards again\nNo data is touched."
                : "Requires the cluster:settings:write permission"
            }
            data-tooltip-align="start"
          >
            Retry failed allocations ({failedAllocations.length})
          </button>
        )}
      </div>

      {/* Two tiers separated by rule: primary figures and secondary reference stats.
          Eight items at one weight read as table, not summary. */}
      <div className={styles.stats}>
        <div className={styles.stat}>
          <span className={styles.statValue}>{health.activeShards}</span>
          <span className={styles.statLabel}>Active shards</span>
        </div>
        {diskTotals && (
          <button
            type="button"
            className={`${styles.stat} ${styles.statButton}`}
            onClick={onSortNodesByDisk}
            data-tooltip="Sort nodes by disk usage"
          >
            <span className={`${styles.statValue} ${diskAvgWarn ? styles.statValueWarn : ""}`}>
              {diskTotals.avgPercent.toFixed(1)}%
            </span>
            <span className={styles.statLabel}>Avg disk used</span>
          </button>
        )}
        <div className={styles.stat}>
          <span className={styles.statValue}>{indices.length}</span>
          <span className={styles.statLabel}>Indices</span>
        </div>
        <button
          type="button"
          className={`${styles.stat} ${styles.statButton}`}
          onClick={() => void navigate(`/${encodeURIComponent(host)}/nodes`)}
          data-tooltip="Open Nodes view"
        >
          <span className={styles.statValue}>{health.numberOfNodes}</span>
          <span className={styles.statLabel}>Nodes</span>
        </button>

        <div className={`${styles.stat} ${styles.statSecondary} ${styles.statGroupStart}`}>
          <span className={styles.statValue}>{health.numberOfDataNodes}</span>
          <span className={styles.statLabel}>Data nodes</span>
        </div>
        <div
          className={`${styles.stat} ${styles.statSecondary}`}
          data-tooltip={phone && totals.docs >= 1e6 ? totals.docs.toLocaleString() : undefined}
        >
          <span className={styles.statValue}>{phone && totals.docs >= 1e6 ? compactCount(totals.docs) : totals.docs.toLocaleString()}</span>
          <span className={styles.statLabel}>Docs</span>
        </div>
        <div className={`${styles.stat} ${styles.statSecondary}`}>
          <span className={styles.statValue}>{formatBytesShort(totals.bytes)}</span>
          <span className={styles.statLabel}>Size</span>
        </div>
        {diskTotals && (
          <div className={`${styles.stat} ${styles.statSecondary}`}>
            <span className={styles.statValue}>{formatBytesShort(diskTotals.capacityBytes)}</span>
            <span className={styles.statLabel}>Disk capacity</span>
          </div>
        )}
      </div>

      {showRetryConfirm && (
        <ConfirmDialog
          title="Retry failed allocations"
          message={`${failedAllocations.length} shard${failedAllocations.length === 1 ? "" : "s"} exhausted the allocator's retry limit. This resets the retry counter cluster-wide and lets it try again — no data is touched, and it's a no-op if there's nothing left to retry.`}
          confirmLabel="Retry"
          onConfirm={() => {
            setShowRetryConfirm(false);
            onRetryFailedAllocations();
          }}
          onCancel={() => setShowRetryConfirm(false)}
        />
      )}
      {showSettings && <ClusterSettingsModal host={host} onClose={() => setShowSettings(false)} />}
    </div>
  );
}
