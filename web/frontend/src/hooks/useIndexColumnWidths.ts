import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { clampColumn, useColumnOverrides } from "./useColumnOverrides";

type FixedColumn = "index" | "size" | "shards" | "unassigned" | "node";

const STORAGE_KEY = "cerebra.indexTable.columns.v1";
const INDEX_MIN = 220;
const INDEX_MAX = 480;
const INDEX_MAX_SHARE = 0.4;

/** Drag limits per column; every node column shares the `node` pair. */
export const COLUMN_LIMITS: Record<FixedColumn, readonly [number, number]> = {
  index: [160, 900],
  size: [56, 240],
  shards: [56, 240],
  unassigned: [72, 400],
  node: [72, 900],
};

export const nodeColumnKey = (name: string) => `node:${name}`;

let canvas: HTMLCanvasElement | null = null;
function textWidth(text: string, el: Element): number {
  canvas ??= document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return 0;
  const cs = getComputedStyle(el);
  ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  return ctx.measureText(text).width;
}

/** The width the widest row asks for. Each [data-index-label] fills what its
 *  cell leaves over, so cell width minus label width is the row's fixed part
 *  (padding, dot, backup marker, caret, count) whatever the column width is. */
function neededIndexWidth(table: HTMLElement): number {
  let needed = 0;
  for (const label of table.querySelectorAll<HTMLElement>("[data-index-label]")) {
    const cell = label.closest("td");
    if (!cell) continue;
    const fixed = cell.getBoundingClientRect().width - label.getBoundingClientRect().width;
    needed = Math.max(needed, fixed + textWidth(label.dataset.indexLabel ?? "", label));
  }
  return Math.ceil(needed) + 2;
}

interface Options {
  tableRef: RefObject<HTMLTableElement | null>;
  scrollRef: RefObject<HTMLDivElement | null>;
  /** Changes whenever the set of visible names (or how they render) changes. */
  measureKey: string;
  metricWidth: number;
}

/**
 * Column widths for the index-first table. Index fits its widest visible name
 * within [220px, min(480px, 40% of the table area)], so long names stop
 * starving the node columns. The user can drag any column, node columns and
 * Unassigned included (double-click goes back to the default: the fitted
 * Index, the metric width, or a node's share of what is left), and the choice
 * is kept per browser.
 */
export function useIndexColumnWidths({ tableRef, scrollRef, measureKey, metricWidth }: Options) {
  const { overrides, commit } = useColumnOverrides(STORAGE_KEY);
  const [needed, setNeeded] = useState<number | null>(null);
  const [areaWidth, setAreaWidth] = useState(0);
  const [moreRight, setMoreRight] = useState(false);

  useLayoutEffect(() => {
    const table = tableRef.current;
    if (!table) return;
    setNeeded(neededIndexWidth(table));
  }, [tableRef, measureKey]);

  // Web fonts can arrive after the initial measurement
  useEffect(() => {
    let cancelled = false;
    void document.fonts?.ready.then(() => {
      if (!cancelled && tableRef.current) setNeeded(neededIndexWidth(tableRef.current));
    });
    return () => {
      cancelled = true;
    };
  }, [tableRef]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      setAreaWidth(el.clientWidth);
      setMoreRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    if (tableRef.current) ro.observe(tableRef.current);
    el.addEventListener("scroll", schedule, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      ro.disconnect();
      el.removeEventListener("scroll", schedule);
    };
  }, [scrollRef, tableRef]);

  const cap = Math.max(INDEX_MIN, Math.min(INDEX_MAX, Math.floor(areaWidth * INDEX_MAX_SHARE) || INDEX_MAX));
  const fitted = Math.min(cap, Math.max(INDEX_MIN, needed ?? INDEX_MIN));
  const stored = (key: string, limits: FixedColumn): number | undefined => {
    const value = overrides[key];
    return value === undefined ? undefined : clampColumn(value, ...COLUMN_LIMITS[limits]);
  };
  const widths = {
    index: stored("index", "index") ?? fitted,
    size: stored("size", "size") ?? metricWidth,
    shards: stored("shards", "shards") ?? metricWidth,
  };
  /** A dragged node column's width; undefined while it shares what is left. */
  const nodeWidth = (name: string) => stored(nodeColumnKey(name), "node");
  const unassignedWidth = (fallback: number) => stored("unassigned", "unassigned") ?? fallback;

  return { widths, nodeWidth, unassignedWidth, moreRight, commit };
}
