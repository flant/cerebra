import { useMemo, useRef, useState } from "react";
import controls from "./IndexTemplateModal.module.css";
import styles from "./DefinitionEditor.module.css";

interface Options<T> {
  form: T | null;
  encode: (value: T) => string;
  decode: (text: string) => T;
  apply: (value: T) => void;
  markDirty: () => void;
  editCount?: number;
  name: string;
  canEdit: boolean;
  busy: boolean;
  maxImportBytes?: number;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : "Invalid JSON definition.";
}

// Name and revision belong to the open dialog. Files only carry the PUT body.
function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text, "\n"], { type: "application/json" }));
  const link = document.createElement("a");
  link.download = `${name}.json`;
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function useDefinitionEditor<T>({ form, encode, decode, apply, markDirty, editCount = 0, name, canEdit, busy, maxImportBytes }: Options<T>) {
  const file = useRef<HTMLInputElement>(null);
  const [text, setText] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [errorState, setErrorState] = useState<{ message: string; editCount: number } | null>(null);
  const error = errorState && errorState.editCount === editCount ? errorState.message : null;
  const isJSON = text !== null;
  const disabled = busy || importing;

  // Keep incomplete text editable. Save and simulation must never fall back
  // to the last valid form when the user is looking at invalid JSON.
  const parsed = useMemo(() => {
    if (text === null) return null;
    try {
      return { value: decode(text) };
    } catch (err) {
      return { value: null, error: message(err) };
    }
  }, [text, decode]);
  const value = parsed ? parsed.value : form;

  function switchMode() {
    if (value === null) return;
    setErrorState(null);
    try {
      if (isJSON) {
        if (canEdit) apply(value);
        setText(null);
      } else {
        setText(encode(value));
      }
    } catch (err) {
      setErrorState({ message: message(err), editCount });
    }
  }

  async function importFile(selected: File) {
    if (maxImportBytes !== undefined && selected.size > maxImportBytes) {
      setErrorState({
        message: `Import failed. File exceeds the ${Math.round(maxImportBytes / (1024 * 1024))} MiB size limit.`,
        editCount,
      });
      return;
    }
    setImporting(true);
    setErrorState(null);
    try {
      const next = decode(await selected.text());
      if (isJSON) setText(encode(next));
      else apply(next);
      markDirty();
    } catch (err) {
      setErrorState({ message: `Import failed. ${message(err)}`, editCount });
    } finally {
      setImporting(false);
    }
  }

  function exportFile() {
    if (!name.trim() || value === null) return;
    setErrorState(null);
    try {
      download(name, encode(value));
    } catch (err) {
      setErrorState({ message: message(err), editCount });
    }
  }

  const alert = error ?? parsed?.error ?? null;
  return {
    value, isJSON, importing, alert,
    controls: (
      <div className={styles.editor}>
        <div className={styles.toolbar}>
          <div className={styles.switcher} role="group" aria-label="Definition view">
            <button type="button" aria-pressed={!isJSON} disabled={disabled || (isJSON && value === null)}
              onClick={isJSON ? switchMode : undefined}>Form</button>
            <button type="button" aria-pressed={isJSON} disabled={disabled || (!isJSON && value === null)}
              onClick={isJSON ? undefined : switchMode}>JSON</button>
          </div>
          <div className={styles.actions}>
            {canEdit && (
              <>
                <input type="file" hidden ref={file} aria-label="Import JSON file" accept=".json,application/json"
                  onChange={(event) => {
                    const selected = event.target.files?.[0];
                    event.target.value = "";
                    if (selected) void importFile(selected);
                  }} />
                <button type="button" disabled={disabled} onClick={() => file.current?.click()}>
                  {importing ? "Importing…" : "Import JSON"}
                </button>
              </>
            )}
            <button type="button" disabled={disabled || !name.trim() || value === null} onClick={exportFile}>
              Export JSON
            </button>
          </div>
        </div>
        {alert && <span className={controls.saveError} role="alert">{alert}</span>}
        {isJSON && (
          <textarea
            aria-label="JSON definition"
            className={`${controls.input} ${styles.json}`}
            readOnly={!canEdit || disabled}
            aria-invalid={Boolean(parsed?.error)}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setErrorState(null);
              markDirty();
            }}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
        )}
      </div>
    ),
  };
}
