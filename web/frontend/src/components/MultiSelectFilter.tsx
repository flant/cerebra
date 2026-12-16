import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useViewportClass } from "../styles/breakpoints";
import { Modal } from "./Modal";
import { TruncatedName } from "./TruncatedName";
import { TogglePill } from "./TogglePill";
import styles from "./MultiSelectFilter.module.css";

interface Props {
  placeholder: string;
  // Options already narrowed by other filters.
  options: string[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
}

// Grafana-style filter: type to search, check to filter. Typed text alone does not filter;
// nothing selected means "show everything".
export function MultiSelectFilter({ placeholder, options, selected, onChange }: Props) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const phone = useViewportClass() === "phone";
  // Popover position and max list height; measured on click for viewport fit.
  const [fit, setFit] = useState<{ up: boolean; listMax: number }>({ up: false, listMax: 240 });

  // Phone sheet is in the top layer; dismiss via Modal, not DOM pointer events.
  useEffect(() => {
    if (!open || phone) return;
    function onPointerDown(e: PointerEvent) {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, phone]);

  // Focus search on open (like native select), but not on phones (keyboard would hide list).
  useEffect(() => {
    if (open && !phone) searchRef.current?.focus();
  }, [open, phone]);

  const visibleOptions = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? options.filter((o) => o.toLowerCase().includes(needle)) : options;
  }, [options, query]);

  function toggle(value: string) {
    const next = new Set(selected);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    onChange(next);
  }

  // Add only matched options, not all; filtering shouldn't pull in unmatched selections.
  function selectVisible() {
    onChange(new Set([...selected, ...visibleOptions]));
  }

  const summary = selected.size > 0 ? `${selected.size} selected` : placeholder;

  const panel = (
    <>
      <input
        ref={searchRef}
        className={styles.search}
        placeholder="Type to filter…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {(query.trim() !== "" || selected.size > 0) && (
        <div className={styles.actionRow}>
          {query.trim() !== "" && (
            <button type="button" className={styles.clearButton} onClick={selectVisible}>
              Select all
            </button>
          )}
          {selected.size > 0 && (
            <button type="button" className={styles.clearButton} onClick={() => onChange(new Set())}>
              Clear selection
            </button>
          )}
        </div>
      )}
      <div className={styles.optionList}>
        {visibleOptions.length === 0 && <div className={styles.emptyNote}>No matches</div>}
        {visibleOptions.map((option) => (
          <TogglePill
            key={option}
            variant="row"
            pressed={selected.has(option)}
            onToggle={() => toggle(option)}
          >
            <span className={styles.optionLabel}>
              <TruncatedName name={option} />
            </span>
          </TogglePill>
        ))}
      </div>
    </>
  );

  return (
    <div className={styles.container} ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        className={styles.trigger}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => {
          const r = triggerRef.current?.getBoundingClientRect();
          if (r) {
            const below = window.innerHeight - r.bottom;
            const up = below < 320 && r.top > below;
            // Search, action row, and padding take ~110px.
            setFit({ up, listMax: Math.max(160, Math.min(640, (up ? r.top : below) - 130)) });
          }
          setOpen((v) => !v);
        }}
      >
        <span className={selected.size > 0 ? styles.triggerSummary : styles.triggerPlaceholder}>{summary}</span>
        <span className={styles.triggerArrow}>{open ? "▲" : "▼"}</span>
      </button>
      {open && !phone && (
        <div
          className={`${styles.popover} ${fit.up ? styles.popoverUp : ""}`}
          style={{ "--list-max": `${fit.listMax}px` } as CSSProperties}
        >
          {panel}
        </div>
      )}
      {open && phone && (
        <Modal
          variant="sheet"
          title={placeholder.replace(/…$/, "")}
          e2e="filter-sheet"
          onClose={() => setOpen(false)}
        >
          <div className={styles.sheetBody}>{panel}</div>
        </Modal>
      )}
    </div>
  );
}
