import { SkeletonTable } from "./Skeleton";
import styles from "../pages/SnapshotsPage.module.css";

const COLUMNS = ["Snapshot", "State", "Indices", "Started", "Duration"];

export function SnapshotsTableSkeleton() {
  return (
    <div className={styles.card}>
      <SkeletonTable columns={COLUMNS} className={styles.table} rows={4} firstWidth="70%" width="50%" />
    </div>
  );
}
