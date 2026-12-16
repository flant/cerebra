import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { NodeSummary, ShardInfo } from "../api/types";
import { useViewportClass } from "../styles/breakpoints";
import { isUnparsed } from "../unparsed";
import { Modal } from "./Modal";
import styles from "./ShardContextMenu.module.css";
import { compareNames } from "../format";

interface Props {
  x: number;
  y: number;
  shard: ShardInfo;
  serviceIndex?: boolean;
  ghost: boolean;
  nodes: NodeSummary[];
  /** Nodes that already hold any copy (primary or replica) of this same index+shard. */
  occupiedNodes: Set<string>;
  canRelocate: boolean;
  onInspect: () => void;
  onRelocate: (toNode: string) => void;
  onClose: () => void;
}

const TRANSFERRING_STATES = new Set(["RELOCATING", "INITIALIZING"]);
// Distance kept from the viewport edges, and between the menu and its chip.
const EDGE_GAP = 8;

/**
 * The chip the menu was opened from. The callers hand over the pointer position
 * (or the chip's lower-left corner for the keyboard), so look for the chip there
 * and fall back to the focused one; the aria-label check keeps a neighbour that
 * happens to sit under the point from being taken for it.
 */
function findSourceChip(x: number, y: number, shard: ShardInfo): HTMLElement | null {
  const prefix = `Shard ${shard.shard} · ${shard.state}`;
  const matches = (el: Element | null): HTMLElement | null => {
    const chip = el?.closest<HTMLElement>('[role="button"][aria-label]') ?? null;
    return chip?.getAttribute("aria-label")?.startsWith(prefix) ? chip : null;
  };
  return matches(document.elementFromPoint(x, y)) ?? matches(document.activeElement);
}

/**
 * Right-click menu on a shard chip: gives one-click relocation to any eligible
 * node (with disk usage at a glance) alongside Inspect, as a keyboard-friendly
 * and large-cluster alternative to dragging across the matrix.
 */
export function ShardContextMenu({
  x,
  y,
  shard,
  serviceIndex,
  ghost,
  nodes,
  occupiedNodes,
  canRelocate,
  onInspect,
  onRelocate,
  onClose,
}: Props) {
  const menuRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const [nodeFilter, setNodeFilter] = useState("");

  const isTransferring = TRANSFERRING_STATES.has(shard.state);
  const canMoveFromHere = !serviceIndex && !ghost && Boolean(shard.node) && !isTransferring;

  // Least-full nodes first so the operator sees the best relocation targets at the top.
  const targetNodes = useMemo(() => {
    return nodes
      .filter((n) => n.name !== shard.node)
      .sort((a, b) => a.diskUsedPercent - b.diskUsedPercent || compareNames(a.name, b.name));
  }, [nodes, shard.node]);

  const showNodeFilter = canMoveFromHere && canRelocate && targetNodes.length > 8;
  const filteredTargetNodes = useMemo(() => {
    const needle = nodeFilter.trim().toLowerCase();
    return needle ? targetNodes.filter((n) => n.name.toLowerCase().includes(needle)) : targetNodes;
  }, [targetNodes, nodeFilter]);

  const phone = useViewportClass() === "phone";
  const sourceChip = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [moreBelow, setMoreBelow] = useState(false);

  // Beside the chip, not on top of it: to its right if that fits, else to its
  // left, else below or above. Always 8px clear of the viewport edges.
  useLayoutEffect(() => {
    if (phone) return;
    const el = menuRef.current;
    if (!el) return;
    const chip = findSourceChip(x, y, shard);
    sourceChip.current = chip;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const clamp = (v: number, size: number, limit: number) => Math.min(Math.max(EDGE_GAP, v), Math.max(EDGE_GAP, limit - size - EDGE_GAP));
    let left = x;
    let top = y;
    if (chip) {
      const a = chip.getBoundingClientRect();
      top = a.top;
      if (a.right + EDGE_GAP + rect.width + EDGE_GAP <= vw) {
        left = a.right + EDGE_GAP;
      } else if (a.left - EDGE_GAP - rect.width >= EDGE_GAP) {
        left = a.left - EDGE_GAP - rect.width;
      } else {
        // No room at either side (a narrow window): under the chip, or over it.
        left = a.left;
        top = a.bottom + EDGE_GAP + rect.height + EDGE_GAP <= vh ? a.bottom + EDGE_GAP : a.top - EDGE_GAP - rect.height;
      }
    }
    el.style.left = `${clamp(left, rect.width, vw)}px`;
    el.style.top = `${clamp(top, rect.height, vh)}px`;
  }, [x, y, shard, phone]);

  // The source chip stays visibly marked while the menu is open (index.css).
  useEffect(() => {
    const chip = sourceChip.current;
    chip?.setAttribute("data-menu-source", "");
    return () => chip?.removeAttribute("data-menu-source");
  }, [phone]);

  // A fade at the foot of the node list while there is more to scroll to.
  const updateMoreBelow = useCallback(() => {
    const list = listRef.current;
    setMoreBelow(!!list && list.scrollHeight - list.scrollTop - list.clientHeight > 4);
  }, []);
  useLayoutEffect(updateMoreBelow, [updateMoreBelow, filteredTargetNodes.length, phone]);

  useEffect(() => {
    // A touch screen would raise the keyboard over the list it just opened.
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    if (showNodeFilter && !coarse && !phone) filterRef.current?.focus();
    else if (!phone) menuRef.current?.focus();

    function onPointerDown(e: PointerEvent) {
      if (!menuRef.current?.contains(e.target as Node)) onClose();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const items = Array.from(
          menuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? [],
        );
        if (items.length === 0) return;
        e.preventDefault();
        const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
        const delta = e.key === "ArrowDown" ? 1 : -1;
        const nextIndex = currentIndex === -1 ? (delta > 0 ? 0 : items.length - 1) : (currentIndex + delta + items.length) % items.length;
        items[nextIndex].focus();
      }
    }
    // The page scrolling moves the chip away from the menu; the node list scrolling must not close it.
    function onScroll(e: Event) {
      if (menuRef.current?.contains(e.target as Node)) return;
      onClose();
    }

    document.addEventListener("keydown", onKeyDown);
    // The sheet is a dialog: it closes itself on a backdrop tap and survives the
    // resizes a phone's address bar causes.
    if (!phone) {
      document.addEventListener("pointerdown", onPointerDown);
      window.addEventListener("resize", onClose);
      window.addEventListener("scroll", onScroll, true);
    }
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [onClose, showNodeFilter, phone]);

  const subtitle = (
    <div className={styles.subtitle}>
      {shard.primary ? "primary" : "replica"} · {shard.state}
      {shard.node ? ` · ${shard.node}` : ""}
    </div>
  );

  const content = (
    <div
      ref={menuRef}
      role="menu"
      tabIndex={-1}
      aria-label={`Actions for ${shard.index} shard ${shard.shard}`}
      className={phone ? styles.sheetContent : styles.menu}
      style={phone ? undefined : { left: x, top: y }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {phone ? (
        <div className={styles.sheetSubtitle}>
          <span className={shard.primary ? styles.primaryDot : styles.replicaDot} />
          {subtitle}
        </div>
      ) : (
        <div className={styles.header}>
          <span className={shard.primary ? styles.primaryDot : styles.replicaDot} />
          <div className={styles.headerText}>
            <div className={styles.title}>
              {shard.index}[{shard.shard}]
            </div>
            {subtitle}
          </div>
        </div>
      )}

      <button
        type="button"
        role="menuitem"
        className={styles.item}
        onClick={() => {
          onClose();
          onInspect();
        }}
      >
        <span>Inspect shard…</span>
      </button>

      {canMoveFromHere && (
        <div className={styles.section}>
          <div className={styles.sectionLabel}>
            <span>Move to node</span>
            <span className={styles.nodeCount} data-e2e="shard-menu-count">
              {nodeFilter.trim() ? `${filteredTargetNodes.length} of ${targetNodes.length}` : targetNodes.length}{" "}
              {targetNodes.length === 1 ? "node" : "nodes"}
            </span>
          </div>
          {!canRelocate ? (
            <div className={styles.note}>Requires the shard:relocate permission</div>
          ) : targetNodes.length === 0 ? (
            <div className={styles.note}>No other nodes available</div>
          ) : (
            <>
              {showNodeFilter && (
                <div className={styles.filterWrap}>
                  <input
                    ref={filterRef}
                    className={styles.filterInput}
                    placeholder="Filter nodes…"
                    aria-label="Filter target nodes"
                    value={nodeFilter}
                    onChange={(e) => setNodeFilter(e.target.value)}
                  />
                </div>
              )}
              <div className={styles.nodeListWrap}>
                <div className={styles.nodeList} ref={listRef} onScroll={updateMoreBelow}>
                  {filteredTargetNodes.length === 0 && <div className={styles.note}>No matching nodes</div>}
                  {filteredTargetNodes.map((node) => {
                    const occupied = occupiedNodes.has(node.name);
                    const diskLabel = isUnparsed(node.unparsed, "diskUsedPercent")
                      ? "—"
                      : `${Math.round(node.diskUsedPercent)}% disk`;
                    return (
                      <button
                        key={node.name}
                        type="button"
                        role="menuitem"
                        className={styles.item}
                        disabled={occupied}
                        onClick={() => {
                          onClose();
                          onRelocate(node.name);
                        }}
                      >
                        <span className={styles.nodeName}>{node.name}</span>
                        <span className={occupied ? styles.occupiedTag : styles.nodeDisk}>
                          {occupied ? `has #${shard.shard}` : diskLabel}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {moreBelow && <div className={styles.fade} data-e2e="shard-menu-fade" aria-hidden="true" />}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );

  if (!phone) return content;
  return (
    <Modal
      variant="sheet"
      title={`${shard.index}[${shard.shard}]`}
      titleAlign="start"
      e2e="shard-menu-sheet"
      onClose={onClose}
    >
      {content}
    </Modal>
  );
}
