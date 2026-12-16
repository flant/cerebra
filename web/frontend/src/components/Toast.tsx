import { useEffect, useRef } from "react";
import styles from "./Toast.module.css";

interface Props {
  message: string;
  kind?: "error" | "success";
  /** Auto-dismiss delay; errors stay until dismissed when omitted. */
  autoHideMs?: number;
  onDismiss: () => void;
}

export function Toast({ message, kind = "error", autoHideMs, onDismiss }: Props) {
  // Ref prevents poll-tick re-renders from restarting the timer when autoHideMs > poll interval.
  const onDismissRef = useRef(onDismiss);

  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    if (!autoHideMs) return;
    const timer = setTimeout(() => onDismissRef.current(), autoHideMs);
    return () => clearTimeout(timer);
  }, [autoHideMs, message]);

  return (
    <div
      className={`${styles.toast} ${kind === "error" ? styles.error : styles.success}`}
      role={kind === "error" ? "alert" : "status"}
      aria-live={kind === "error" ? "assertive" : "polite"}
      aria-atomic="true"
    >
      <span className={styles.message}>{message}</span>
      <button type="button" className={styles.dismiss} onClick={onDismiss} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}
