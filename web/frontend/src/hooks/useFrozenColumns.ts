import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useColumnOverrides } from "./useColumnOverrides";

/** Widths of the header cells that take part in the layout: a column hidden
 *  with display: none has no box and no grid column. */
export function visibleCellWidths(row: Element): number[] {
  return Array.from(row.children)
    .filter((cell) => cell.getClientRects().length > 0)
    .map((cell) => cell.getBoundingClientRect().width);
}

interface Options {
  storageKey: string;
  /** Ids of the visible columns, in order. */
  columns: readonly string[];
  tableRef: RefObject<HTMLTableElement | null>;
  /** The scroll area: when its width changes the automatic widths are taken again. */
  areaRef: RefObject<HTMLElement | null>;
  /** Changes when the content that decides the automatic widths changes. */
  layoutKey: string;
  /** False where the table is not laid out as a table (phone cards). */
  enabled: boolean;
}

/**
 * Widths for a table laid out by its content. Until the operator drags a
 * column the table keeps its automatic layout, untouched. From the first drag
 * it switches to a fixed layout: dragged columns take their own widths and the
 * others keep what the automatic layout gave them. The table is then exactly
 * as wide as its columns: narrower leaves room on the right, wider scrolls.
 *
 * The automatic widths are taken again when the area width, the content
 * (`layoutKey`) or the web fonts change, always from a new table element
 * (`tableKey`): Chromium keeps a table that was laid out fixed at its fixed
 * widths when it is switched back to the automatic layout in place, so a
 * measurement there reads the old widths back. They are never read while web
 * fonts are still loading, which would freeze the fallback font's metrics.
 */
export function useFrozenColumns({ storageKey, columns, tableRef, areaRef, layoutKey, enabled }: Options) {
  const { overrides, commit } = useColumnOverrides(storageKey);
  const [natural, setNatural] = useState<number[] | null>(null);
  const [tableKey, setTableKey] = useState(0);
  const [seenLayoutKey, setSeenLayoutKey] = useState(layoutKey);
  const [dragging, setDragging] = useState(false);
  const [fontsLoaded, setFontsLoaded] = useState(() => document.fonts?.status !== "loading");
  const naturalRef = useRef<number[] | null>(null);
  const draggingRef = useRef(false);

  useLayoutEffect(() => {
    naturalRef.current = natural;
  });

  // New content means new automatic widths from a new element
  if (seenLayoutKey !== layoutKey) {
    setSeenLayoutKey(layoutKey);
    if (natural !== null && !dragging) {
      setNatural(null);
      setTableKey((key) => key + 1);
    }
  }

  const invalidate = useCallback(() => {
    if (draggingRef.current || naturalRef.current === null) return;
    naturalRef.current = null;
    setNatural(null);
    setTableKey((key) => key + 1);
  }, []);

  const hasOverrides = columns.some((column) => overrides[column] !== undefined);
  const measuring = enabled && natural === null && hasOverrides;

  // One automatic render, read before paint, then the fixed layout.
  useLayoutEffect(() => {
    if (!measuring || !fontsLoaded) return;
    const row = tableRef.current?.tHead?.rows[0];
    if (row) setNatural(visibleCellWidths(row));
  }, [measuring, fontsLoaded, tableRef, tableKey]);

  useEffect(() => {
    const fonts = document.fonts;
    if (!fonts) return;
    const done = () => {
      setFontsLoaded(true);
      invalidate();
    };
    fonts.addEventListener("loadingdone", done);
    // Fonts that finished between the first render and this effect.
    let cancelled = false;
    void fonts.ready.then(() => {
      if (!cancelled) setFontsLoaded(true);
    });
    return () => {
      cancelled = true;
      fonts.removeEventListener("loadingdone", done);
    };
  }, [invalidate]);

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    let last = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === last) return;
      last = el.clientWidth;
      invalidate();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [areaRef, invalidate]);

  // Fixed until the next fresh measurement; natural widths preserve the automatic layout's appearance
  const fixed = enabled && natural !== null && natural.length === columns.length;
  const widthOf = (column: string): number | undefined => {
    if (!fixed || natural === null) return undefined;
    const index = columns.indexOf(column);
    return index < 0 ? undefined : (overrides[column] ?? natural[index]);
  };

  const onStart = useCallback((headerWidths: number[]) => {
    // Capture from automatic layout only; fixed layout uses header's dragged widths
    if (naturalRef.current === null) {
      naturalRef.current = headerWidths;
      setNatural(headerWidths);
    }
    draggingRef.current = true;
    setDragging(true);
  }, []);
  const onEnd = useCallback(() => {
    draggingRef.current = false;
    setDragging(false);
  }, []);

  return { fixed, tableKey, widthOf, commit, onStart, onEnd };
}
