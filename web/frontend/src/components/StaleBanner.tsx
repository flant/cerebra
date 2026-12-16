import { useEffect, useState } from "react";
import { formatAge } from "../format";
import styles from "./StaleBanner.module.css";

interface Props {
  /** When the data on screen was fetched (ms since epoch). */
  lastSuccessAt: number;
  error: string;
}

/** The last poll failed but data is still shown: say so, with its age and the error. */
export function StaleBanner({ lastSuccessAt, error }: Props) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);
  return (
    <div className={styles.banner} role="status" data-e2e="stale-banner">
      <strong className={styles.title}>Data is stale - last updated {formatAge(now - lastSuccessAt)}</strong>
      <span className={styles.error}>{error}</span>
    </div>
  );
}

export function UnavailableOverviewDetails({ fields }: { fields?: string[] }) {
  if (!fields?.length) return null;
  return (
    <div className={styles.banner} role="status">
      <strong className={styles.title}>Some cluster details are unavailable</strong>
      <span className={styles.error}>{fields.join(", ")}</span>
    </div>
  );
}
