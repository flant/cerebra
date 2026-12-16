import { SkeletonBlock, SkeletonLine } from "./Skeleton";
import styles from "./OverviewSkeleton.module.css";

const STATS = 6;
const FILTERS = 2;

export function OverviewSkeleton() {
  return (
    <div>
      <div className={styles.card}>
        <div className={styles.identity}>
          <SkeletonLine width="220px" />
          <SkeletonLine width="140px" />
        </div>
        <div className={styles.stats}>
          {Array.from({ length: STATS }, (_, i) => (
            <div key={i} className={styles.stat}>
              <SkeletonLine width="40px" />
              <SkeletonLine width="64px" />
            </div>
          ))}
        </div>
      </div>

      <div className={styles.board}>
        <div className={styles.boardFilters}>
          {Array.from({ length: FILTERS }, (_, i) => (
            <SkeletonBlock key={i} height="32px" width="200px" />
          ))}
        </div>
        <SkeletonBlock height="360px" />
      </div>
    </div>
  );
}
