import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { clampColumn } from "../hooks/useColumnOverrides";
import { visibleCellWidths } from "../hooks/useFrozenColumns";
import styles from "./ColumnResizer.module.css";

const KEY_STEP = 16;

interface Props {
  // Column storage key.
  column: string;
  label: string;
  min: number;
  max: number;
  // Current width for aria-valuenow.
  width?: number;
  // Called once at drag start with all header widths (for fixed layout).
  onStart?: (headerWidths: number[]) => void;
  // Live update for columns that move together (replaces default <col> update).
  onLive?: (width: number) => void;
  // Called after every drag, moved or not.
  onEnd?: () => void;
  // Commit the width; null resets to default. Click (no move) doesn't commit.
  onCommit: (column: string, width: number | null) => void;
}

function headerWidths(th: HTMLTableCellElement): number[] {
  return th.parentElement ? visibleCellWidths(th.parentElement) : [];
}

// Find the <col> by cell position (no per-column ref needed). Drag restyles it directly.
function liveTarget(th: HTMLTableCellElement): HTMLElement {
  const colgroup = th.closest("table")?.querySelector(":scope > colgroup");
  let index = 0;
  for (let cell = th.previousElementSibling; cell; cell = cell.previousElementSibling) {
    if (cell.getClientRects().length > 0) index += 1;
  }
  return (colgroup?.children[index] as HTMLElement | undefined) ?? th;
}

// Drag handle: resize by dragging, reset with double-click or Enter, arrow keys adjust by 16px.
export function ColumnResizer({ column, label, min, max, width, onStart, onLive, onEnd, onCommit }: Props) {
  function onPointerDown(e: ReactPointerEvent<HTMLSpanElement>) {
    if (e.button !== 0) return;
    const th = e.currentTarget.closest("th");
    if (!th) return;
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget;
    const startX = e.clientX;
    const start = th.getBoundingClientRect().width;
    let current = Math.round(start);
    let moved = false;
    onStart?.(headerWidths(th));
    handle.setPointerCapture(e.pointerId);
    const follow = (clientX: number) => {
      if (Math.abs(clientX - startX) < 1) return;
      moved = true;
      current = clampColumn(start + clientX - startX, min, max);
      if (onLive) onLive(current);
      else liveTarget(th).style.width = `${current}px`;
    };
    const move = (ev: PointerEvent) => follow(ev.clientX);
    const finish = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", cancel);
      if (moved) onCommit(column, current);
      onEnd?.();
    };
    // Use release point, not last move (final moves may coalesce away).
    const up = (ev: PointerEvent) => {
      follow(ev.clientX);
      finish();
    };
    const cancel = () => finish();
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", cancel);
  }

  function onKeyDown(e: KeyboardEvent<HTMLSpanElement>) {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const th = e.currentTarget.closest("th");
      if (!th) return;
      onStart?.(headerWidths(th));
      const now = width ?? th.getBoundingClientRect().width;
      onCommit(column, clampColumn(now + (e.key === "ArrowRight" ? KEY_STEP : -KEY_STEP), min, max));
      onEnd?.();
    } else if (e.key === "Enter") {
      e.preventDefault();
      onCommit(column, null);
    }
  }

  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize the ${label} column`}
      aria-valuenow={width === undefined ? undefined : Math.round(width)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className={styles.handle}
      data-tooltip="Drag to resize, double-click to reset"
      data-tooltip-pos="below"
      onPointerDown={onPointerDown}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onCommit(column, null);
      }}
      onKeyDown={onKeyDown}
    />
  );
}
