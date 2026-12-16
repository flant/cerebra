import styles from "./PendingChanges.module.css";

export interface Change {
  path: string;
  oldValue: string | undefined;
  newValue: string;
}

interface Props {
  changes: Change[];
  saving: boolean;
  saveMessage: { text: string; ok: boolean } | null;
  onSave: () => void;
  /**
   * Drops the fixed positioning for a dialog footer: position: fixed resolves
   * against the viewport, not the dialog, so the panel would hang off its edges.
   */
  inline?: boolean;
}

export function PendingChanges({ changes, saving, saveMessage, onSave, inline = false }: Props) {
  // A successful save clears `changes`, but `saveMessage` must stay visible
  // until the dialog closes or the page navigates away — hence hiding only
  // once there's neither.
  if (changes.length === 0 && !saveMessage) return null;

  return (
    <div
      className={`${styles.wrapper} ${inline ? styles.inline : ""}`}
      data-fills-footer={inline ? "" : undefined}
    >
      <div className={styles.title}>Pending changes ({changes.length})</div>
      <div className={styles.diffList}>
        {changes.map((change) => (
          <div key={change.path} className={styles.diffRow}>
            <span className={styles.diffKey}>{change.path}</span>
            <span className={styles.diffOld}>{change.oldValue ?? "(unset)"}</span>
            <span className={styles.diffArrow}>→</span>
            <span className={styles.diffNew}>{change.newValue || "(unset)"}</span>
          </div>
        ))}
      </div>
      <div className={styles.footer}>
        <button type="button" className={styles.saveButton} onClick={onSave} disabled={saving || changes.length === 0}>
          {saving ? "Saving…" : `Save ${changes.length} change${changes.length > 1 ? "s" : ""}`}
        </button>
        {saveMessage && (
          <span className={saveMessage.ok ? styles.saveStatusOk : styles.saveStatusError}>{saveMessage.text}</span>
        )}
      </div>
    </div>
  );
}
