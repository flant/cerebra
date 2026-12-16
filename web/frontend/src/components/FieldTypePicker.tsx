import { useEffect, useId, useMemo, useRef, useState } from "react";
import { FIELD_TYPE_GROUPS } from "../mappings";
import styles from "./FieldTypePicker.module.css";

interface Props {
  value: string;
  disabled?: boolean;
  onChange: (type: string) => void;
}

interface Flat {
  type: string;
  group: string;
  // First entry of its group in filtered list; draws the group heading.
  firstOfGroup: boolean;
}

// Grouped list, filtered and flattened for keyboard navigation.
function matches(query: string): Flat[] {
  const needle = query.trim().toLowerCase();
  const out: Flat[] = [];
  for (const group of FIELD_TYPE_GROUPS) {
    const hits = group.types.filter((t) => !needle || t.includes(needle));
    hits.forEach((type, i) => out.push({ type, group: group.label, firstOfGroup: i === 0 }));
  }
  return out;
}

// Combobox (not <select>) so the list can be searched, grouped, and a custom type typed in.
export function FieldTypePicker({ value, disabled, onChange }: Props) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const options = useMemo(() => (open ? matches(query) : []), [open, query]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      if (!containerRef.current?.contains(e.target as Node)) {
        setOpen(false);
        setQuery("");
        setActive(0);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  // Keep highlighted row in view when arrowing past visible area.
  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  function close(): void {
    setOpen(false);
    setQuery("");
    setActive(0);
  }

  function commit(type: string): void {
    const next = type.trim();
    // Empty box means "leave as-is"; don't wipe the type.
    if (next) onChange(next);
    close();
    inputRef.current?.blur();
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void {
    if (e.key === "Escape") {
      if (!open) return;
      // Stop propagation so the template modal doesn't close on Escape.
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (options.length === 0 ? 0 : (i + step + options.length) % options.length));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      // Highlighted row if list open; otherwise the typed query (allows custom types).
      commit(open && options[active] ? options[active].type : query);
    }
  }

  return (
    <div className={styles.picker} ref={containerRef}>
      <input
        ref={inputRef}
        className={styles.input}
        // Show committed type until opened for editing.
        value={open ? query : value}
        placeholder={value || "type"}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          if (!open) setOpen(true);
        }}
        onFocus={() => {
          setOpen(true);
          setQuery("");
          setActive(0);
        }}
        onBlur={(e) => {
          // Don't commit on blur; onMouseDown on the option handles it.
          if (open && !containerRef.current?.contains(e.relatedTarget as Node | null)) close();
        }}
        onKeyDown={onKeyDown}
        disabled={disabled}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-label="Field type"
      />
      {open && (
        <div className={styles.dropdown} id={listId} data-e2e="field-type-list" role="listbox" tabIndex={-1} ref={listRef}>
          {options.length === 0 ? (
            <div className={styles.empty}>
              No matching type. Press Enter to use “{query.trim()}”.
            </div>
          ) : (
            options.map((o, i) => (
              <div key={o.type}>
                {o.firstOfGroup && <div className={styles.groupLabel}>{o.group}</div>}
                <button
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={o.type === value}
                  data-active={i === active}
                  className={styles.option}
                  // Keyboard scrolling can move a row under a stationary pointer.
                  onMouseMove={() => setActive(i)}
                  // onMouseDown prevents blur from closing the list first.
                  onMouseDown={(e) => {
                    e.preventDefault();
                    commit(o.type);
                  }}
                >
                  {o.type}
                  {o.type === value && <span className={styles.check}>✓</span>}
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
