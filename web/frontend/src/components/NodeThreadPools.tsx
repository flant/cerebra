import { useMemo, useState, type ReactNode } from "react";
import type { NodeMemoryStat, NodeSummary, ThreadPoolStat } from "../api/types";
import { formatBytesShort } from "../format";
import { isUnparsed } from "../unparsed";
import { SkeletonLine } from "./Skeleton";
import { UnparsedValue } from "./UnparsedValue";
import styles from "./NodeThreadPools.module.css";

interface Props {
  node: NodeSummary;
  // All pools cluster-wide (shared by all expanded rows; see NodesTable).
  pools: ThreadPoolStat[] | null;
  poolsError: string | null;
  poolsLoading: boolean;
  // Memory data shared like pools; see NodesTable.
  memory: NodeMemoryStat[] | null;
  memoryError: string | null;
  memoryLoading: boolean;
}

// Pool with zero activity; hidden by default, shown by "Show all". A pool with
// an unreadable counter is not idle - its 0 is unknown, not measured.
function isIdle(pool: ThreadPoolStat): boolean {
  if (pool.unparsed?.length) return false;
  return pool.active === 0 && pool.queue === 0 && pool.rejected === 0 && pool.completed === 0;
}

/** A pool counter, or "?" when the cluster's value didn't parse. */
function PoolValue({ pool, field, children }: { pool: ThreadPoolStat; field: string; children: ReactNode }) {
  return isUnparsed(pool.unparsed, field) ? <UnparsedValue /> : <>{children}</>;
}

const POOL_LABELS: Record<string, string> = {
  young: "Young gen",
  old: "Old gen",
  survivor: "Survivor",
};

// Thread pools and memory for one node; parent fetches cluster-wide. This filters and renders.
export function NodeThreadPools({
  node,
  pools,
  poolsError,
  poolsLoading,
  memory,
  memoryError,
  memoryLoading,
}: Props) {
  const [showAll, setShowAll] = useState(false);
  const nodeName = node.name;

  const nodePools = useMemo(() => (pools ?? []).filter((p) => p.nodeName === nodeName), [pools, nodeName]);
  const visiblePools = useMemo(
    () => (showAll ? nodePools : nodePools.filter((p) => !isIdle(p))),
    [nodePools, showAll],
  );
  const hiddenCount = nodePools.length - visiblePools.length;
  const nodeMemory = useMemo(() => (memory ?? []).find((m) => m.nodeName === nodeName), [memory, nodeName]);
  // Go maps iterate in random order; sort to keep rows stable across refreshes.
  const sortedJVMPools = useMemo(
    () => (nodeMemory ? [...nodeMemory.jvmPools].sort((a, b) => a.pool.localeCompare(b.pool)) : []),
    [nodeMemory],
  );
  const sortedBreakers = useMemo(
    () => (nodeMemory ? [...nodeMemory.breakers].sort((a, b) => a.breaker.localeCompare(b.breaker)) : []),
    [nodeMemory],
  );

  return (
    <div className={styles.panel}>
      <div className={styles.section}>
        {memoryLoading && !nodeMemory && (
          <div className={styles.skeletonBlock}>
            <SkeletonLine width="80%" />
            <SkeletonLine width="65%" />
            <SkeletonLine width="70%" />
          </div>
        )}
        {memoryError && <p className={styles.noteError}>{memoryError}</p>}
        {!memoryLoading && !memoryError && !nodeMemory && <p className={styles.note}>No data.</p>}

        <div className={styles.nodeBlock}>
          <div className={styles.memoryBlockLabel}>Node</div>
          <div className={styles.nodeFactsRow}>
            <div className={styles.nodeFact}>
              <span className={styles.modalFactLabel}>CPU</span>
              <span className={styles.poolName}>{isUnparsed(node.unparsed, "cpu") ? <UnparsedValue /> : `${node.cpu}%`}</span>
            </div>
            <div className={styles.nodeFact}>
              <span className={styles.modalFactLabel}>Load (1m)</span>
              <span className={styles.poolName}>
                {isUnparsed(node.unparsed, "load1m") ? (
                  <UnparsedValue />
                ) : (
                  <>
                    {node.load1m.toFixed(2)}
                    {!!node.cpuCores && ` / ${node.cpuCores} cores`}
                  </>
                )}
              </span>
            </div>
            <div className={styles.nodeFact}>
              <span className={styles.modalFactLabel}>Heap</span>
              <span className={styles.poolName}>
                {isUnparsed(node.unparsed, "heapPercent") ? <UnparsedValue /> : `${node.heapUsed} / ${node.heapMax}`}
              </span>
            </div>
            {!!node.ramTotal && (
              <div className={styles.nodeFact}>
                <span className={styles.modalFactLabel}>RAM</span>
                <span className={styles.poolName}>{node.ramTotal}</span>
              </div>
            )}
          </div>
          <div className={styles.nodeFactsRow}>
            <div className={styles.nodeFact}>
              <span className={styles.modalFactLabel}>Disk</span>
              <span className={styles.poolName}>
                {isUnparsed(node.unparsed, "diskUsedPercent") ? (
                  <UnparsedValue />
                ) : (
                  `${node.diskAvail} free / ${node.diskTotal}`
                )}
              </span>
            </div>
            <div className={styles.nodeFact}>
              <span className={styles.modalFactLabel}>IP</span>
              <span className={styles.poolName}>{node.ip}</span>
            </div>
            <div className={styles.nodeFact}>
              <span className={styles.modalFactLabel}>Uptime</span>
              <span className={styles.poolName}>{node.uptime}</span>
            </div>
            <div className={styles.nodeFact}>
              <span className={styles.modalFactLabel}>Version</span>
              <span className={styles.poolName}>{node.version}</span>
            </div>
          </div>
        </div>

        {nodeMemory && (
          <div className={styles.memoryGrid}>
            <div className={styles.memoryBlock}>
              <div className={styles.memoryBlockLabel}>JVM heap</div>
              <table className={styles.table}>
                <tbody>
                  {sortedJVMPools.map((p) => (
                    <tr key={p.pool}>
                      <td className={styles.poolName}>{POOL_LABELS[p.pool] ?? p.pool}</td>
                      <td className={styles.numeric}>
                        {formatBytesShort(p.usedBytes)} / {p.maxBytes > 0 ? formatBytesShort(p.maxBytes) : "unbounded"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className={styles.memoryBlock}>
              <div className={styles.memoryBlockLabel}>Circuit breakers</div>
              <table className={styles.table}>
                <tbody>
                  {sortedBreakers.map((b) => {
                    const pct = b.limitBytes > 0 ? (b.estimatedBytes / b.limitBytes) * 100 : 0;
                    return (
                      <tr
                        key={b.breaker}
                        className={pct >= 85 ? styles.rowRejected : pct >= 60 ? styles.rowQueued : undefined}
                      >
                        <td className={styles.poolName}>
                          {b.breaker}
                          {b.tripped > 0 && <span className={styles.trippedMark}> tripped ×{b.tripped}</span>}
                        </td>
                        <td className={styles.numeric}>
                          {formatBytesShort(b.estimatedBytes)} / {formatBytesShort(b.limitBytes)} ({pct.toFixed(0)}%)
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      <div className={styles.section}>
        <div className={styles.sectionHeader}>
          <span className={styles.sectionLabel}>Thread pools</span>
          {nodePools.length > 0 && (
            <button type="button" className={styles.toggleButton} onClick={() => setShowAll((v) => !v)}>
              {showAll ? "Show only active" : `Show all (${hiddenCount} idle hidden)`}
            </button>
          )}
        </div>

        {poolsLoading && visiblePools.length === 0 && (
          <div className={styles.skeletonBlock}>
            <SkeletonLine width="90%" />
            <SkeletonLine width="85%" />
            <SkeletonLine width="88%" />
            <SkeletonLine width="80%" />
          </div>
        )}
        {poolsError && <p className={styles.noteError}>{poolsError}</p>}
        {!poolsLoading && !poolsError && visiblePools.length === 0 && (
          <p className={styles.note}>{nodePools.length === 0 ? "No data." : "No active pools — all idle."}</p>
        )}

        {visiblePools.length > 0 && (
          <div className={styles.tableScroll}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Pool</th>
                  <th className={styles.numeric}>Active</th>
                  <th className={styles.numeric}>Queue</th>
                  <th className={styles.numeric}>Rejected</th>
                  <th className={styles.numeric}>Completed</th>
                  <th className={styles.numeric}>Largest</th>
                  <th className={styles.numeric}>Size</th>
                </tr>
              </thead>
              <tbody>
                {visiblePools.map((p) => (
                  <tr key={p.pool} className={p.rejected > 0 ? styles.rowRejected : p.queue > 0 ? styles.rowQueued : undefined}>
                    <td className={`${styles.poolName} ${styles.poolNameCell}`} data-tooltip={p.pool}>
                      {p.pool}
                    </td>
                    <td className={styles.numeric}>
                      <PoolValue pool={p} field="active">{p.active}</PoolValue>
                    </td>
                    <td className={styles.numeric}>
                      <PoolValue pool={p} field="queue">{p.queue}</PoolValue>
                    </td>
                    <td className={styles.numeric}>
                      <PoolValue pool={p} field="rejected">{p.rejected}</PoolValue>
                    </td>
                    <td className={styles.numeric}>
                      <PoolValue pool={p} field="completed">{p.completed}</PoolValue>
                    </td>
                    <td className={styles.numeric}>
                      <PoolValue pool={p} field="largest">{p.largest}</PoolValue>
                    </td>
                    <td className={styles.numeric}>
                      <PoolValue pool={p} field="size">{p.size || "unbounded"}</PoolValue>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
