import { useEffect, useRef, useState } from "react";
import styles from "./ComposedOfEditor.module.css";

interface Props {
  canEdit: boolean;
  /** The chosen component template names, in composed_of order. */
  value: string[];
  /** Every component template on the cluster, offered in the dropdown. */
  options: string[];
  onChange: (value: string[]) => void;
}

/**
 * composed_of as chips plus a picker: a name matching no component template
 * is a silent no-op at apply time, so the list is picked, not typed. Order
 * is kept - ES applies composed_of in list order, later overriding earlier.
 */
export function ComposedOfEditor({ canEdit, value, options, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  function removeChip(name: string): void {
    onChange(value.filter((v) => v !== name));
  }

  function addChip(name: string): void {
    onChange([...value, name]);
    setQuery("");
    inputRef.current?.focus();
  }

  const needle = query.trim().toLowerCase();
  const available = options
    .filter((o) => !value.includes(o))
    .filter((o) => !needle || o.toLowerCase().includes(needle));

  return (
    <div className={styles.field} ref={containerRef}>
      <span className={styles.label}>Composed of</span>

      <div className={styles.content}>
        <div className={styles.inputFrame}>
          {value.map((name) => (
            <span key={name} className={styles.chip}>
              {name}
              {canEdit && (
                <button
                  type="button"
                  className={styles.chipRemove}
                  onClick={() => removeChip(name)}
                  aria-label={`Remove component ${name}`}
                >
                  ×
                </button>
              )}
            </span>
          ))}

          {canEdit && (
            <div className={styles.picker}>
              <input
                ref={inputRef}
                className={styles.pickerInput}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onFocus={() => setOpen(true)}
                onBlur={(e) => {
                  if (!containerRef.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
                }}
                placeholder={
                  options.length === 0
                    ? "No component templates on this cluster yet"
                    : value.length === 0
                      ? "Add a component…"
                      : ""
                }
                disabled={options.length === 0}
                aria-label="Add component"
              />
              {open && options.length > 0 && (
                <div className={styles.dropdown} role="listbox" tabIndex={-1}>
                  {available.length === 0 ? (
                    <div className={styles.dropdownEmpty}>
                      {value.length === options.length ? "Every component template is added." : "No matches"}
                    </div>
                  ) : (
                    available.map((name) => (
                      <button
                        key={name}
                        type="button"
                        role="option"
                        tabIndex={-1}
                        aria-selected={false}
                        className={styles.dropdownOption}
                        // onMouseDown, not onClick: blur closes the dropdown
                        // first and removes the option before it registers.
                        onMouseDown={(e) => {
                          e.preventDefault();
                          addChip(name);
                        }}
                      >
                        {name}
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {value.length === 0 && !canEdit && <span className={styles.fieldHint}>None.</span>}
        {value.length > 1 && (
          <span className={styles.fieldHint}>Applied in order; a later one overrides a setting or field an earlier one sets.</span>
        )}
      </div>
    </div>
  );
}
