import { useEffect, useState } from "react";
import { api, ApiRequestError } from "../api/client";
import type { IndexSnapshotCoverage } from "../api/types";
import { formatTimestamp } from "../format";
import { Modal } from "./Modal";
import styles from "./SnapshotCoveragePopover.module.css";

interface Props {
  host: string;
  index: string;
  onClose: () => void;
}

/**
 * Shown by clicking the backed-up indicator next to an index's size in the
 * Overview matrix header — the same question IndexDetailDrawer answers for
 * the delete guard, but reachable without opening the full index modal.
 */
export function SnapshotCoveragePopover({ host, index, onClose }: Props) {
  const [coverage, setCoverage] = useState<IndexSnapshotCoverage | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .indexSnapshotCoverage(host, index)
      .then((result) => !cancelled && setCoverage(result))
      .catch((err) => !cancelled && setError(err instanceof ApiRequestError ? err.message : "Failed to load"));
    return () => {
      cancelled = true;
    };
  }, [host, index]);

  const unverified = coverage?.unverified ?? [];
  const backedUp = (coverage?.snapshots.length ?? 0) > 0;

  return (
    <Modal title={index} width="auto" onClose={onClose}>
      {error && <div className={styles.note}>{error}</div>}
      {!error && !coverage && <div className={styles.note}>Checking snapshots…</div>}

      {coverage && !backedUp && unverified.length === 0 && (
        <div className={styles.note}>Not held by any successful snapshot.</div>
      )}

      {coverage && backedUp && (
        <div className={styles.table}>
          <div className={`${styles.row} ${styles.headerRow}`}>
            <span>Repository</span>
            <span>Name</span>
            <span>Finished</span>
          </div>
          {coverage.snapshots.map((ref) => (
            <div key={`${ref.repository}/${ref.snapshot}`} className={styles.row}>
              <span className={styles.repo}>{ref.repository}</span>
              <span className={styles.name}>{ref.snapshot}</span>
              <span className={styles.time}>{formatTimestamp(ref.endTime)}</span>
            </div>
          ))}
        </div>
      )}

      {unverified.length > 0 && (
        <div className={styles.warning}>
          Could not read {unverified.map((u) => `${u.repository} (${u.error})`).join(", ")}
        </div>
      )}
    </Modal>
  );
}
