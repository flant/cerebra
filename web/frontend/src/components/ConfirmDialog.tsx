import { useEffect, useRef, useState, type ReactNode } from "react";
import { Modal } from "./Modal";
import styles from "./ConfirmDialog.module.css";

interface Props {
  title: string;
  /** The consequence, spelled out. A plain string for most callers; a node
   * for ones that need more than text (e.g. a list of affected shards). */
  message: ReactNode;
  confirmLabel?: string;
  /** Styles the confirm button as destructive. */
  danger?: boolean;
  busy?: boolean;
  /**
   * When set, the confirm button stays disabled until the user types this text
   * — a stronger speed bump than a bare click for actions a misclick shouldn't
   * trigger. A "copy" button sits beside it so it can be pasted, not retyped.
   */
  confirmText?: string;
  /** Caps the dialog width; the default suits a short message. */
  width?: number;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = "Confirm",
  danger = false,
  busy = false,
  confirmText,
  width = 400,
  onConfirm,
  onCancel,
}: Props) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    // Focus the input field if typed confirmation needed, else the confirm button (for Enter).
    if (confirmText) inputRef.current?.focus();
    else confirmRef.current?.focus();
  }, [confirmText]);

  const confirmDisabled = busy || (confirmText != null && typed !== confirmText);

  function copyConfirmText() {
    if (!confirmText) return;
    // execCommand('copy') avoids permission prompt (unlike navigator.clipboard); textarea goes in bodyRef.
    const container = bodyRef.current;
    if (!container) return;
    const area = document.createElement("textarea");
    area.value = confirmText;
    area.style.position = "absolute";
    area.style.opacity = "0";
    area.style.pointerEvents = "none";
    container.appendChild(area);
    area.focus();
    area.select();
    try {
      document.execCommand("copy");
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Silent failure is fine; user can type manually.
    } finally {
      container.removeChild(area);
      inputRef.current?.focus();
    }
  }

  return (
    <Modal
      title={title}
      role="alertdialog"
      width={width}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className={styles.cancelButton} onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            className={danger ? styles.dangerButton : styles.confirmButton}
            onClick={onConfirm}
            disabled={confirmDisabled}
          >
            {busy ? "Working…" : confirmLabel}
          </button>
        </>
      }
    >
      <div ref={bodyRef}>
        <div className={styles.message}>{message}</div>
        {confirmText != null && (
          <div className={styles.typedConfirm}>
            <label className={styles.typedConfirmLabel}>
              Type{" "}
              <span className={styles.typedConfirmTargetRow}>
                <span className={styles.typedConfirmTarget}>{confirmText}</span>
                <button
                  type="button"
                  className={styles.copyIconButton}
                  onClick={copyConfirmText}
                  data-tooltip={copied ? "Copied" : "Copy to clipboard"}
                  aria-label="Copy to clipboard"
                >
                  {copied ? "✓" : "⧉"}
                </button>
              </span>{" "}
              to confirm
            </label>
            <input
              ref={inputRef}
              type="text"
              className={styles.typedConfirmInput}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !confirmDisabled) onConfirm();
              }}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        )}
      </div>
    </Modal>
  );
}
