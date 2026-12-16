import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiRequestError } from "../api/client";
import { useDiscardChanges } from "../hooks/useDiscardChanges";
import { Modal } from "./Modal";
import { PendingChanges, type Change } from "./PendingChanges";
import { TogglePill } from "./TogglePill";
import styles from "../pages/IndexSettingsPage.module.css";

interface Props {
  title: ReactNode;
  loading: boolean;
  loadError: string | null;
  filter?: string;
  onFilter: (filter: string) => void;
  showDefaults: boolean;
  onToggleDefaults: () => void;
  changes: Change[];
  reserveFooter?: boolean;
  onSave?: () => Promise<void>;
  onClose: () => void;
  children: ReactNode;
}

export function SettingsDialog({
  title, loading, loadError, filter, onFilter, showDefaults, onToggleDefaults,
  changes, reserveFooter, onSave, onClose, children,
}: Props) {
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const closeTimer = useRef<number | null>(null);
  const { requestClose, dialog } = useDiscardChanges(changes.length, onClose);

  useEffect(() => () => {
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
  }, []);

  async function save() {
    if (!onSave || !changes.length) return;
    setSaving(true);
    setSaveMessage(null);
    try {
      await onSave();
      setSaveMessage({ text: "Settings saved.", ok: true });
      closeTimer.current = window.setTimeout(onClose, 700);
    } catch (err) {
      setSaveMessage({ text: err instanceof ApiRequestError ? err.message : "Failed to save", ok: false });
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Modal
        title={title}
        width={860}
        align="top"
        disableBackdropClose={changes.length > 0}
        onClose={requestClose}
        headerExtra={
          <TogglePill pressed={showDefaults} onToggle={onToggleDefaults}>
            Show defaults
          </TogglePill>
        }
        footer={
          // Modal reserves a strip even when PendingChanges itself renders nothing.
          reserveFooter || changes.length > 0 || saveMessage ? (
            <PendingChanges changes={changes} saving={saving} saveMessage={saveMessage} onSave={save} inline />
          ) : undefined
        }
      >
        {loading && <p className={styles.loading}>Loading settings…</p>}
        {loadError && <p className={styles.error}>{loadError}</p>}
        {!loading && !loadError && filter !== undefined && (
          <div className={styles.filterRow}>
            <input
              className={styles.filterInput}
              placeholder="Filter settings…"
              aria-label="Filter settings"
              value={filter}
              onChange={(e) => onFilter(e.target.value)}
            />
          </div>
        )}
        {children}
      </Modal>
      {dialog}
    </>
  );
}
