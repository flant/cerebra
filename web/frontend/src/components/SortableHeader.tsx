import type { ReactNode } from "react";

/** The four class names a table's own CSS module supplies to the header. */
export interface SortableHeaderClasses {
  numeric: string;
  sortButton: string;
  sortArrow: string;
  sortArrowActive: string;
}

interface Props<K extends string> {
  label: string;
  sortBy: K;
  sortKey: K;
  ascending: boolean;
  onToggle: (key: K) => void;
  numeric?: boolean;
  className?: string;
  classes: SortableHeaderClasses;
  /** The column's resize handle. */
  children?: ReactNode;
}

/**
 * A sortable `<th>`: the label, an arrow that only the active column shows,
 * and aria-sort. Generic over the key so each table keeps its own union.
 */
export function SortableHeader<K extends string>({
  label,
  sortBy,
  sortKey,
  ascending,
  onToggle,
  numeric,
  className,
  classes,
  children,
}: Props<K>) {
  const active = sortKey === sortBy;
  return (
    <th
      className={`${numeric ? classes.numeric : ""} ${className ?? ""}`.trim() || undefined}
      aria-sort={active ? (ascending ? "ascending" : "descending") : "none"}
    >
      <button type="button" className={classes.sortButton} onClick={() => onToggle(sortBy)}>
        {label}
        <span className={`${classes.sortArrow} ${active ? classes.sortArrowActive : ""}`}>
          {active ? (ascending ? "▲" : "▼") : "▲"}
        </span>
      </button>
      {children}
    </th>
  );
}
