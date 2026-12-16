import styles from "./ProgressBar.module.css";

interface Props {
  percent: number;
  /** e.g. "612.4mb / 1.7gb" — shown next to the bar. */
  detail?: string;
  label?: string;
}

/**
 * A full-width progress bar for a long-running operation (snapshot create,
 * restore) — unlike NodesTable's Meter, which is a small fixed-width gauge
 * sized for a table cell.
 */
export function ProgressBar({ percent, detail, label }: Props) {
  const clamped = Math.min(100, Math.max(0, percent));
  return (
    <div className={styles.wrapper}>
      {label && <div className={styles.label}>{label}</div>}
      <div className={styles.row}>
        <div className={styles.track}>
          <div className={styles.fill} style={{ width: `${clamped}%` }} />
        </div>
        <span className={styles.percent}>{Math.round(clamped)}%</span>
      </div>
      {detail && <div className={styles.detail}>{detail}</div>}
    </div>
  );
}
