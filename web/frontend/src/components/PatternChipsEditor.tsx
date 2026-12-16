import { useState } from "react";
import styles from "./ComposedOfEditor.module.css";

interface Props {
  canEdit: boolean;
  /** The patterns, in the order they'll be saved. */
  value: string[];
  onChange: (value: string[]) => void;
}

/**
 * Index patterns as chips: ComposedOfEditor's row without its dropdown, since
 * a glob is typed, not picked. Enter or a comma commits a chip.
 */
export function PatternChipsEditor({ canEdit, value, onChange }: Props) {
  const [draft, setDraft] = useState("");

  function commitDraft(): void {
    const pattern = draft.trim();
    if (!pattern || value.includes(pattern)) {
      setDraft("");
      return;
    }
    onChange([...value, pattern]);
    setDraft("");
  }

  function removeChip(pattern: string): void {
    onChange(value.filter((v) => v !== pattern));
  }

  return (
    <div className={styles.field}>
      <span className={styles.label}>Index patterns</span>

      <div className={styles.content}>
        <div className={styles.inputFrame}>
          {value.map((pattern) => (
            <span key={pattern} className={styles.chip}>
              {pattern}
              {canEdit && (
                <button
                  type="button"
                  className={styles.chipRemove}
                  onClick={() => removeChip(pattern)}
                  aria-label={`Remove pattern ${pattern}`}
                >
                  ×
                </button>
              )}
            </span>
          ))}

          {canEdit && (
            <div className={styles.picker}>
              <input
                className={styles.pickerInput}
                value={draft}
                onChange={(e) => {
                  // Comma commits as a chip and starts the next one
                  if (e.target.value.includes(",")) {
                    const parts = e.target.value.split(",");
                    const rest = parts.pop() ?? "";
                    const seen = new Set(value);
                    const toAdd: string[] = [];
                    for (const part of parts) {
                      const trimmed = part.trim();
                      if (trimmed && !seen.has(trimmed)) {
                        seen.add(trimmed);
                        toAdd.push(trimmed);
                      }
                    }
                    if (toAdd.length > 0) onChange([...value, ...toAdd]);
                    setDraft(rest);
                    return;
                  }
                  setDraft(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitDraft();
                  }
                }}
                onBlur={commitDraft}
                placeholder={value.length === 0 ? "logs-*" : ""}
                aria-label="Add index pattern"
              />
            </div>
          )}
        </div>

        {value.length === 0 && !canEdit && <span className={styles.fieldHint}>None.</span>}
      </div>
    </div>
  );
}
