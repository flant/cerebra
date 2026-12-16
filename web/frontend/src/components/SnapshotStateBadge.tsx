import { snapshotTone, type SnapshotTone } from "../format";
import styles from "./SnapshotStateBadge.module.css";

// A shape besides colour (WCAG 1.4.1); IN_PROGRESS gets a spinner from CSS instead.
const GLYPH: Record<SnapshotTone, string> = { success: "✓", warning: "!", danger: "✕", running: "" };

/** The one rendering of a snapshot's state, shared by the list and the detail dialog. */
export function SnapshotStateBadge({ state }: { state: string }) {
  const tone = snapshotTone(state);
  return (
    <span className={`${styles.badge} ${styles[tone]}`} data-state={state.toLowerCase()}>
      <span className={tone === "running" ? styles.spinner : styles.glyph} aria-hidden="true">
        {GLYPH[tone]}
      </span>
      {state}
    </span>
  );
}
