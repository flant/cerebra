import { SkeletonTable } from "./Skeleton";
import styles from "./NodesTable.module.css";

const COLUMNS = ["Name", "Load (1m)", "CPU", "Heap", "Disk", "Uptime", "Shards", "Version"];

export function NodesTableSkeleton() {
  return (
    <div className={styles.wrapper}>
      <SkeletonTable columns={COLUMNS} rows={3} firstWidth="60%" width="70%" />
    </div>
  );
}
