import { useMemo, useState } from "react";
import type { SnapshotInfo } from "../api/types";
import { compareNames, formatBytesShort, formatDuration, formatTimestamp, isoUtc, restoreBlockReason, snapshotTone } from "../format";
import { useSnapshotSizes } from "../hooks/useSnapshotSizes";
import { useViewportClass } from "../styles/breakpoints";
import { BreakableName } from "./BreakableName";
import { Modal } from "./Modal";
import { SnapshotStateBadge } from "./SnapshotStateBadge";
import { TruncatedName } from "./TruncatedName";
import styles from "./SnapshotDetailModal.module.css";

interface Props {
  host: string;
  repo: string;
  snapshot: SnapshotInfo;
  /** Indices currently on the cluster, to mark which ones still exist. */
  existingIndices: string[];
  busy: boolean;
  canRestore: boolean;
  canDelete: boolean;
  onRestore: () => void;
  onDelete: () => void;
  onClose: () => void;
}

export function SnapshotDetailModal({
  host,
  repo,
  snapshot,
  existingIndices,
  busy,
  canRestore,
  canDelete,
  onRestore,
  onDelete,
  onClose,
}: Props) {
  const [filter, setFilter] = useState("");
  const sizes = useSnapshotSizes(host, repo, snapshot.name, snapshot.state);
  const phone = useViewportClass() === "phone";

  const existing = useMemo(() => new Set(existingIndices), [existingIndices]);
  const indices = useMemo(() => {
    const sorted = [...snapshot.indices].sort((a, b) => compareNames(a, b));
    const needle = filter.trim().toLowerCase();
    return needle ? sorted.filter((i) => i.toLowerCase().includes(needle)) : sorted;
  }, [snapshot.indices, filter]);

  const inProgress = snapshot.state === "IN_PROGRESS";
  const restoreBlock = restoreBlockReason(snapshot, canRestore);

  const time = (iso?: string) => (
    <span className={styles.metaValue} data-nowrap="" data-tooltip={isoUtc(iso)}>
      {formatTimestamp(iso)}
    </span>
  );

  return (
    <Modal
      title={
        <span className={styles.titleStack}>
          <SnapshotStateBadge state={snapshot.state} />
          <span className={styles.title}>
            <BreakableName name={snapshot.name} />
          </span>
        </span>
      }
      width="auto"
      titleAlign="start"
      onClose={onClose}
      footer={
        <>
          {/* Delete sits apart from the other two so it isn't hit by
              accident while reaching for Restore. */}
          <button
            type="button"
            className={styles.dangerButton}
            disabled={busy || !canDelete}
            data-tooltip={canDelete ? undefined : "Requires the snapshot:delete permission"}
            data-tooltip-align="start"
            onClick={onDelete}
          >
            Delete
          </button>
          <button type="button" className={styles.secondaryButton} onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className={styles.primaryButton}
            disabled={busy || restoreBlock !== undefined}
            data-tooltip={restoreBlock}
            data-tooltip-align="end"
            onClick={onRestore}
          >
            Restore
          </button>
        </>
      }
    >
      <div className={styles.content}>
        <div className={styles.metaGrid}>
          <div className={`${styles.meta} ${styles.metaDate}`}>
            <span className={styles.metaLabel}>Started</span>
            {time(snapshot.startTime)}
          </div>
          <div className={`${styles.meta} ${styles.metaDate}`}>
            <span className={styles.metaLabel}>Finished</span>
            {inProgress ? <span className={styles.metaValue}>running</span> : time(snapshot.endTime)}
          </div>
          <div className={styles.meta}>
            <span className={styles.metaLabel}>Duration</span>
            <span className={styles.metaValue} data-nowrap="">
              {inProgress ? "—" : formatDuration(snapshot.durationMillis)}
            </span>
          </div>
          <div className={styles.meta}>
            <span className={styles.metaLabel}>Shards</span>
            <span className={styles.metaValue} data-nowrap="">
              {snapshot.shardsSuccessful}/{snapshot.shardsTotal}
              {snapshot.shardsFailed > 0 && (
                <span className={`${styles.failedCount} ${styles[snapshotTone(snapshot.state)]}`}>
                  {" "}
                  · {snapshot.shardsFailed} failed
                </span>
              )}
            </span>
          </div>
          <div className={styles.meta}>
            <span className={styles.metaLabel}>Size</span>
            <span className={styles.metaValue}>
              {inProgress ? "—" : sizes ? formatBytesShort(sizes.total) : "…"}
            </span>
          </div>
          <div className={styles.meta}>
            <span className={styles.metaLabel}>Indices</span>
            <span className={styles.metaValue}>{snapshot.indices.length}</span>
          </div>
          <div className={styles.meta}>
            <span className={styles.metaLabel}>Global state</span>
            <span className={styles.metaValue}>{snapshot.includeGlobalState ? "included" : "excluded"}</span>
          </div>
          <div className={styles.meta}>
            <span className={styles.metaLabel}>Version</span>
            <span className={styles.metaValue}>{snapshot.version ?? "—"}</span>
          </div>
          <div className={styles.meta}>
            <span className={styles.metaLabel}>Repository</span>
            <span className={styles.metaValue}>{repo}</span>
          </div>
        </div>

        <div className={styles.section}>
          <div className={styles.sectionHeader}>
            <span className={styles.sectionLabel}>
              Indices ({snapshot.indices.length})
              {existingIndices.length > 0 && (
                <span className={styles.sectionNote}>
                  {" "}
                  · “on cluster” marks names that already exist
                </span>
              )}
            </span>
            {snapshot.indices.length > 8 && (
              <input
                className={styles.filterInput}
                placeholder="Filter…"
                aria-label="Filter indices"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            )}
          </div>
          {phone ? (
            <ul className={styles.indexListScroll} data-e2e="snapshot-index-list">
              {indices.map((index) => (
                <li key={index} className={styles.indexRow}>
                  <span className={styles.indexRowName}>
                    <BreakableName name={index} />
                  </span>
                  <span className={styles.indexRowSize}>
                    {sizes?.byIndex[index] !== undefined ? formatBytesShort(sizes.byIndex[index]) : "—"}
                  </span>
                  {existing.has(index) && <span className={styles.onClusterTag}>on cluster</span>}
                </li>
              ))}
            </ul>
          ) : (
            <div className={styles.indexListScroll} data-e2e="snapshot-index-list">
              <table className={styles.indexTable}>
                <thead>
                  <tr>
                    <th className={styles.indexTableName}>Name</th>
                    <th className={styles.indexTableSize}>Size</th>
                    <th className={styles.indexTableOnCluster}>On cluster</th>
                  </tr>
                </thead>
                <tbody>
                  {indices.map((index) => (
                    <tr key={index}>
                      <td className={styles.indexName}>
                        <TruncatedName name={index} />
                      </td>
                      <td className={styles.indexSize}>
                        {sizes?.byIndex[index] !== undefined ? formatBytesShort(sizes.byIndex[index]) : "—"}
                      </td>
                      <td className={styles.indexTableOnCluster}>
                        {existing.has(index) && <span className={styles.existsMark}>✓</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {indices.length === 0 && <div className={styles.emptyNote}>No indices match.</div>}
          {snapshot.indices.length > 8 && (
            <div className={styles.counter} data-e2e="snapshot-index-counter">
              {indices.length === 0 ? 0 : 1}–{indices.length} of {snapshot.indices.length}
            </div>
          )}
        </div>

        {snapshot.failures && snapshot.failures.length > 0 && (
          <div className={styles.section}>
            <span className={styles.sectionLabel}>Failures</span>
            <pre className={styles.failures}>{JSON.stringify(snapshot.failures, null, 2)}</pre>
          </div>
        )}
      </div>
    </Modal>
  );
}
