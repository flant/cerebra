import styles from "./HealthBadge.module.css";

interface HealthBadgeProps {
  status: string;
  label?: string;
  // Large size for headline treatment (status is main reading).
  size?: "default" | "large";
}

export function HealthBadge({ status, label, size = "default" }: HealthBadgeProps) {
  const normalized = status.toLowerCase();
  return (
    <span
      className={`${styles.badge} ${styles[normalized] ?? ""} ${size === "large" ? styles.large : ""}`}
    >
      <span className={styles.dot} />
      {label ?? status}
    </span>
  );
}
