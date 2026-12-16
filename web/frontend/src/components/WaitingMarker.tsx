import styles from "./WaitingMarker.module.css";

const WAITING_TOOLTIP = "Load is high while CPU is low: threads are waiting,\nusually on disk I/O, GC or locks";

// Hourglass showing high load with low CPU: threads are waiting (I/O, GC, locks).
export function WaitingMarker({ className }: { className?: string }) {
  return (
    <span className={className ? `${styles.root} ${className}` : styles.root} data-e2e="waiting-marker" data-tooltip={WAITING_TOOLTIP} role="img" aria-label="Threads are waiting">
      <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
        <path d="M2 1h8M2 11h8M3 1c0 3 3 3 3 5s-3 2-3 5M9 1c0 3-3 3-3 5s3 2 3 5" fill="none" stroke="currentColor" strokeWidth="1.2" />
      </svg>
    </span>
  );
}
