import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import Sortable, { type SortableEvent } from "sortablejs";
import { api } from "../api/client";
import type { ClusterHealth, IndexSummary, NodeSummary, ShardInfo, SnapshotCacheStatus, RecoveryPlan } from "../api/types";
import { compareNames, formatBytesShort, formatRefreshedAt } from "../format";
import { getNodeStress } from "../indexPrefix";
import { getNodeMetrics, type MetricLevel, type NodeMetric } from "../nodeMetrics";
import { useViewportClass } from "../styles/breakpoints";
import { useMe } from "../hooks/useMeContext";
import { useRecoveryPlan } from "../hooks/useRecoveryPlan";
import { clampColumn, useColumnOverrides } from "../hooks/useColumnOverrides";
import { ColumnResizer } from "./ColumnResizer";
import { IndexDetailDrawer } from "./IndexDetailDrawer";
import { IndexFirstTable } from "./IndexFirstTable";
import { IndexSettingsModal } from "../pages/IndexSettingsPage";
import { MultiSelectFilter } from "./MultiSelectFilter";
import { TruncatedName } from "./TruncatedName";
import { WaitingMarker } from "./WaitingMarker";
import { RecoverUnassignedModal } from "./RecoverUnassignedModal";
import { ShardContextMenu } from "./ShardContextMenu";
import { ShardPopover } from "./ShardPopover";
import { SnapshotCoveragePopover } from "./SnapshotCoveragePopover";
import { isUnparsed } from "../unparsed";
import { UnparsedValue } from "./UnparsedValue";
import styles from "./ShardBoard.module.css";

interface Props {
  host: string;
  health: ClusterHealth;
  nodes: NodeSummary[];
  indices: IndexSummary[];
  shards: ShardInfo[];
  snapshotCache?: SnapshotCacheStatus;
  onRefreshSnapshotCache: () => Promise<unknown>;
  onRelocate: (shard: ShardInfo, toNode: string) => void;
  onCloseIndex: (index: string) => void;
  onOpenIndex: (index: string) => void;
  onDeleteIndex: (index: string, overrideMissingSnapshot: boolean) => Promise<void>;
  onRefreshIndex: (index: string) => void;
  onFlushIndex: (index: string) => void;
  onForceMergeIndex: (index: string) => void;
  onClearCacheIndex: (index: string) => void;
  onRecoverUnassigned: (revision: string, index?: string) => void;
  recoveryEpoch: number;
  onShardCancelled: () => void;
  /** Incremented by parent when the user clicks "Avg disk used" KPI. */
  sortByDiskSignal?: number;
}

function isSystemIndex(name: string) {
  return name.startsWith(".");
}

const UNHEALTHY_SHARD_STATES = new Set(["RELOCATING", "INITIALIZING", "UNASSIGNED"]);
const TRANSFERRING_STATES = new Set(["RELOCATING", "INITIALIZING"]);
// Wide enough for toggle and real production node names.
const NODE_COLUMN_WIDTH = 240;
// Minimum legible width; actual width from table-layout: fixed and card width.
const INDEX_COLUMN_WIDTH = 150;
// Storage key for node and shared index column widths (affects page indices count).
const MATRIX_COLUMNS_KEY = "cerebra.matrix.columns.v1";
const NODE_COLUMN_LIMITS = [140, 600] as const;
const INDEX_COLUMN_LIMITS = [80, 600] as const;
const MIN_INDICES_PER_PAGE = 3;
const MAX_INDICES_PER_PAGE = 16;
// Below this many chips per row a column reads as cramped rather than legible.
const MIN_CHIPS_PER_ROW = 4;
// Size a chip to hold "12 345.6mb"; 2 per row is enough when sizes shown.
const SIZED_CHIP_WIDTH = 64;
const MIN_SIZED_CHIPS_PER_ROW = 2;

// Chip geometry mirrors ShardBoard.module.css; must stay in sync.
const CHIP_WIDTH = 26;
const CHIP_GAP = 4;
const CELL_PADDING = 8;
// Cell border takes 2px with border-box (1px border × 2 cells).
const CELL_BORDER = 2;
const CELL_CHROME = CELL_PADDING * 2 + CELL_BORDER;

function shardKey(s: ShardInfo) {
  return `${s.index}::${s.shard}::${s.primary ? "p" : "r"}`;
}

/**
 * One rendered chip. A ghost is the preview of an in-flight shard drawn on its
 * destination node; the shard itself still lives (and stays draggable) on the
 * source node, so ghosts are read-only duplicates.
 */
type ShardCell = { shard: ShardInfo; ghost: boolean };

function fillClass(level: MetricLevel) {
  if (level === "danger") return styles.statBarFillDanger;
  if (level === "warn") return styles.statBarFillWarn;
  return styles.statBarFill;
}

function pctClass(level: MetricLevel) {
  if (level === "danger") return styles.statBarPctDanger;
  if (level === "warn") return styles.statBarPctWarn;
  return styles.statBarPct;
}

/**
 * One line of four labelled mini bars under a node's name: heap, disk, cpu and
 * load. Levels, labels and the load-per-core scaling come from getNodeMetrics,
 * the same judgement the Nodes page and the Table headers use. A value the
 * backend could not parse shows "?" instead of an empty bar.
 */
function NodeMiniBars({ node, metrics }: { node: NodeSummary; metrics: ReturnType<typeof getNodeMetrics> }) {
  const bars: { label: string; metric: NodeMetric; title: string; unparsed: boolean; tick?: number }[] = [
    {
      label: "heap",
      metric: metrics.heap,
      title: `heap used: ${node.heapUsed} / ${node.heapMax}`,
      unparsed: isUnparsed(node.unparsed, "heapPercent") || isUnparsed(node.unparsed, "heapUsedBytes"),
    },
    {
      label: "disk",
      metric: metrics.disk,
      title: `disk free: ${node.diskAvail} / ${node.diskTotal}`,
      unparsed: isUnparsed(node.unparsed, "diskUsedPercent") || isUnparsed(node.unparsed, "diskAvailBytes"),
      tick: metrics.disk.warn,
    },
    {
      label: "cpu",
      metric: metrics.cpu,
      title: `process cpu: ${node.cpu}%`,
      unparsed: isUnparsed(node.unparsed, "cpu"),
    },
    {
      label: "load",
      metric: metrics.load,
      title: node.cpuCores
        ? `1min load avg: ${node.load1m.toFixed(2)} across ${node.cpuCores} cores`
        : "1min load avg: cores unknown",
      unparsed: isUnparsed(node.unparsed, "load1m"),
    },
  ];

  return (
    <div className={styles.statBarsFrame}>
    <div className={styles.statBars}>
      {bars.map(({ label, metric, title, unparsed, tick }) => (
        <div key={label} className={styles.statBar} data-tooltip={unparsed ? undefined : title}>
          <div className={styles.statBarTop}>
            <span className={styles.statBarLabel}>{label}</span>
            {unparsed ? <UnparsedValue /> : <span className={pctClass(metric.level)}>{Number.isFinite(metric.percent) ? `${Math.round(metric.percent)}%` : "—"}</span>}
          </div>
          <div className={styles.statBarTrack}>
            {!unparsed && Number.isFinite(metric.percent) && (
              <div className={fillClass(metric.level)} style={{ width: `${Math.min(100, Math.max(0, metric.percent))}%` }} />
            )}
            {tick != null && tick > 0 && tick < 100 && (
              <span className={styles.watermarkTick} style={{ left: `${tick}%` }} aria-hidden="true" />
            )}
          </div>
        </div>
      ))}
    </div>
    </div>
  );
}

/** The node name's tooltip: what the Attributes disclosure used to show, plus the shard count. */
function nodeTooltip(node: NodeSummary): string {
  const lines = [node.name, `${node.shards} shard${node.shards === 1 ? "" : "s"}`];
  for (const [key, value] of Object.entries(node.attributes ?? {})) lines.push(`${key}: ${value}`);
  return lines.join("\n");
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/** The header's size line spelled out, which also gives it back in full where a narrow column cuts it. */
function metaTooltip(info: IndexSummary): string | undefined {
  if (["storeSizeBytes", "primary", "replica"].some((f) => isUnparsed(info.unparsed, f))) return undefined;
  const line = `${info.storeSize} · ${info.primary}p/${info.replica}r`;
  return `${line}\n${info.primary} ${plural(info.primary, "primary", "primaries")}, ${info.replica} ${plural(info.replica, "replica", "replicas")} of each, ${info.storeSize} on disk`;
}

/**
 * One shard chip. Shared by the node rows and the unassigned row so both render
 * identically; only the node rows wrap it in a SortableJS container, and an
 * unassigned shard carries no `data-shard-key`, so it can't be dragged (there
 * is nowhere to drag it *from*).
 */
function ShardChip({
  cell,
  serviceIndex,
  showSize,
  onSelect,
  onContextMenu,
}: {
  cell: ShardCell;
  serviceIndex?: boolean;
  showSize: boolean;
  onSelect: () => void;
  onContextMenu: (x: number, y: number) => void;
}) {
  const { shard, ghost } = cell;
  const bytes = shard.storeBytes ?? 0;
  const sizeText = bytes > 0 ? formatBytesShort(bytes) : "";
  const isTransferring = TRANSFERRING_STATES.has(shard.state);
  const draggable = !serviceIndex && !ghost && Boolean(shard.node);

  // Always lead with state + primary/replica — the one thing every chip has,
  // regardless of ghost/unassigned/transferring status — then append the
  // move direction where there is one.
  const kind = shard.primary ? "primary" : "replica";
  let title = `Shard ${shard.shard} · ${shard.state} (${kind})`;
  if (ghost) title = `Shard ${shard.shard} · ${shard.state} (${kind}) ← ${shard.node}`;
  else if (isTransferring && shard.relocatingTo)
    title = `Shard ${shard.shard} · ${shard.state} (${kind}) → ${shard.relocatingTo}`;
  if (sizeText) title += ` · ${sizeText}`;

  return (
    <div
      className={`${styles.shardChip} ${shard.primary ? styles.shardChipPrimary : styles.shardChipReplica} ${shard.state === "RELOCATING" ? styles.shardChipRelocating : ""} ${shard.state === "INITIALIZING" ? styles.shardChipInitializing : ""} ${ghost ? styles.shardChipGhost : ""} ${!shard.node ? styles.shardChipUnassigned : ""} ${showSize ? styles.shardChipSized : ""}`}
      // No data-shard-key on ghost; SortableJS drags the real shard (source node).
      data-shard-key={draggable ? shardKey(shard) : undefined}
      // Use data-tooltip (TooltipLayer) instead of native title for theme-aware colors.
      data-tooltip={title}
      role="button"
      tabIndex={0}
      aria-label={title}
      onClick={onSelect}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu(e.clientX, e.clientY);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        } else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
          e.preventDefault();
          const rect = e.currentTarget.getBoundingClientRect();
          onContextMenu(rect.left, rect.bottom + 4);
        }
      }}
    >
      {showSize ? (
        <>
          <span>{shard.shard}</span>
          {sizeText && <span className={styles.shardChipSize}>{sizeText}</span>}
        </>
      ) : (
        shard.shard
      )}
    </div>
  );
}

const STATE_NOTE_CLASS: Record<string, string> = {
  relocating: styles.stateRelocating,
  initializing: styles.stateInitializing,
  unassigned: styles.stateUnassigned,
};

function cellKey(node: string, index: string) {
  return `${node}\u0000${index}`;
}

/** Row key for shards that have no node at all; see `hasUnassigned`. */
const UNASSIGNED_ROW = "\u0000unassigned";

function SortControl({
  label,
  value,
  options,
  onChangeKey,
  ascending,
  onToggleDirection,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChangeKey: (value: string) => void;
  ascending: boolean;
  onToggleDirection: () => void;
}) {
  return (
    <div className={styles.sortControl}>
      <span className={styles.sortControlLabel}>{label}</span>
      <div className={styles.nodeSortGroup}>
        <select
          className={styles.nodeSortSelect}
          value={value}
          onChange={(e) => onChangeKey(e.target.value)}
          aria-label={label}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={styles.nodeSortButton}
          onClick={onToggleDirection}
          data-tooltip={`Sort ${ascending ? "descending" : "ascending"}`}
        >
          <span className={styles.nodeSortArrow}>{ascending ? "▲" : "▼"}</span>
        </button>
      </div>
    </div>
  );
}

export function ShardBoard({
  host,
  health,
  nodes,
  indices,
  shards,
  snapshotCache,
  onRefreshSnapshotCache,
  onRelocate,
  onCloseIndex,
  onOpenIndex,
  onDeleteIndex,
  onRefreshIndex,
  onFlushIndex,
  onForceMergeIndex,
  onClearCacheIndex,
  onRecoverUnassigned,
  recoveryEpoch,
  onShardCancelled,
  sortByDiskSignal = 0,
}: Props) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { can } = useMe();
  const canRelocate = can("shard:relocate");
  const cellRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const shardsByKey = useRef<Map<string, ShardInfo>>(new Map());
  const containerRef = useRef<HTMLDivElement>(null);
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const justDraggedRef = useRef(false);
  const [chosenView, setChosenView] = useState<"table" | "matrix">("table");
  // The Matrix needs room for chips and mini bars; a phone shows the Table (its card list) only.
  const phone = useViewportClass() === "phone";
  const viewMode = phone ? "table" : chosenView;
  const setViewMode = setChosenView;
  const [groupByPrefix, setGroupByPrefix] = useState(false);
  const [showShardSizes, setShowShardSizes] = useState(false);
  const [highlightStressed, setHighlightStressed] = useState(false);
  const [showSystemIndices, setShowSystemIndices] = useState(false);
  const [showClosedIndices, setShowClosedIndices] = useState(false);
  const [showRestoredIndices, setShowRestoredIndices] = useState(false);
  const [onlyUnhealthy, setOnlyUnhealthy] = useState(false);
  const [snapshotFilter, setSnapshotFilter] = useState<"all" | "with" | "without">("all");
  const [nodeSortKey, setNodeSortKey] = useState<"name" | "diskUsedPercent">("name");
  const [nodesAscending, setNodesAscending] = useState(true);
  // Default to largest indices first (heavy consumers visible immediately).
  const [indexSortKey, setIndexSortKey] = useState<"name" | "storeSizeBytes">("storeSizeBytes");
  const [indicesAscending, setIndicesAscending] = useState(false);
  const [selectedIndexNames, setSelectedIndexNames] = useState<Set<string>>(() => {
    const param = searchParams.get("index");
    return param ? new Set([param]) : new Set();
  });
  const [selectedNodeNames, setSelectedNodeNames] = useState<Set<string>>(() => {
    const param = searchParams.get("node");
    return param ? new Set([param]) : new Set();
  });
  const prevDiskSignal = useRef(sortByDiskSignal);
  if (sortByDiskSignal !== prevDiskSignal.current) {
    prevDiskSignal.current = sortByDiskSignal;
    setNodeSortKey("diskUsedPercent");
    setNodesAscending(false);
  }

  const queryIndex = searchParams.get("index");
  const queryNode = searchParams.get("node");
  const appliedQueryRef = useRef<string>("");
  const queryKey = `${queryIndex ?? ""}::${queryNode ?? ""}`;
  if (queryKey !== appliedQueryRef.current) {
    appliedQueryRef.current = queryKey;
    if (queryIndex) setSelectedIndexNames(new Set([queryIndex]));
    if (queryNode) setSelectedNodeNames(new Set([queryNode]));
  }

  const hasActiveFilters =
    selectedNodeNames.size > 0 ||
    selectedIndexNames.size > 0 ||
    snapshotFilter !== "all" ||
    showSystemIndices ||
    showClosedIndices ||
    showRestoredIndices ||
    onlyUnhealthy ||
    highlightStressed;
  function clearFilters() {
    setSelectedNodeNames(new Set());
    setSelectedIndexNames(new Set());
    setSnapshotFilter("all");
    setShowSystemIndices(false);
    setShowClosedIndices(false);
    setShowRestoredIndices(false);
    setOnlyUnhealthy(false);
    setHighlightStressed(false);
    if (queryIndex || queryNode) {
      setSearchParams({}, { replace: true });
    }
  }
  const [selectedIndex, setSelectedIndex] = useState<string | null>(null);
  const [settingsIndex, setSettingsIndex] = useState<string | null>(null);
  const [coverageIndex, setCoverageIndex] = useState<string | null>(null);
  const plan = useRecoveryPlan(host, undefined, recoveryEpoch);
  const unassignedPrimaries = plan?.revision ? plan.shards : [];
  const [confirmedPlan, setConfirmedPlan] = useState<RecoveryPlan | null>(null);

  // Read once per host; alias set only changes when restoring through Cerebra.
  const [restoredIndexNames, setRestoredIndexNames] = useState<Set<string>>(new Set());
  useEffect(() => {
    let cancelled = false;
    api
      .restoredIndices(host)
      .then((result) => {
        if (!cancelled) setRestoredIndexNames(new Set(result.map((r) => r.index)));
      })
      .catch(() => {
        // Non-critical: the toggle just shows nothing extra if this fails.
      });
    return () => {
      cancelled = true;
    };
  }, [host]);

  const [selectedShard, setSelectedShard] = useState<{ shard: ShardInfo } | null>(
    null,
  );
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    shard: ShardInfo;
    ghost: boolean;
  } | null>(null);
  const [page, setPage] = useState(0);
  const [indicesPerPage, setIndicesPerPage] = useState(MAX_INDICES_PER_PAGE);
  const [indexColumnWidth, setIndexColumnWidth] = useState(INDEX_COLUMN_WIDTH);
  const [nodeColumnWidth, setNodeColumnWidth] = useState(NODE_COLUMN_WIDTH);
  const [refreshingSnapshotCache, setRefreshingSnapshotCache] = useState(false);
  const matrixTableRef = useRef<HTMLTableElement>(null);
  const { overrides: columnOverrides, commit: commitColumn } = useColumnOverrides(MATRIX_COLUMNS_KEY);
  const nodeOverride =
    columnOverrides.node === undefined ? undefined : clampColumn(columnOverrides.node, ...NODE_COLUMN_LIMITS);
  const indexOverride =
    columnOverrides.index === undefined ? undefined : clampColumn(columnOverrides.index, ...INDEX_COLUMN_LIMITS);

  /** During a drag every index column follows the handle; width 0 lets the
   *  fixed layout size the table to its columns instead of stretching them. */
  const liveIndexWidth = (width: number) => {
    const table = matrixTableRef.current;
    if (!table) return;
    table.style.width = "0px";
    for (const th of table.querySelectorAll<HTMLElement>("thead [data-matrix-col]")) th.style.width = `${width}px`;
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const nodeWidth = nodeOverride ?? NODE_COLUMN_WIDTH;
    const chipWidth = showShardSizes ? SIZED_CHIP_WIDTH : CHIP_WIDTH;
    const minChips = showShardSizes ? MIN_SIZED_CHIPS_PER_ROW : MIN_CHIPS_PER_ROW;

    const observer = new ResizeObserver((entries) => {
      // Measured from the parent, not from this card: when the table is
      // wider than the card it pushes the card open, so reading the card's
      // own width feeds the table's overflow back in as "available" space
      // and the column count never drops.
      const parent = el!.parentElement;
      const style = getComputedStyle(el!);
      const chrome =
        Number.parseFloat(style.paddingLeft) +
        Number.parseFloat(style.paddingRight) +
        Number.parseFloat(style.borderLeftWidth) +
        Number.parseFloat(style.borderRightWidth);
      const outer = parent ? parent.clientWidth : (entries[0]?.contentRect.width ?? 0) + chrome;
      const width = Math.max(0, outer - chrome);
      const available = Math.max(0, width - nodeWidth);
      setNodeColumnWidth(nodeWidth);
      if (indexOverride !== undefined) {
        // Use operator's exact width; fit as many columns as possible.
        setIndicesPerPage(
          Math.min(MAX_INDICES_PER_PAGE, Math.max(MIN_INDICES_PER_PAGE, Math.floor(available / indexOverride))),
        );
        setIndexColumnWidth(indexOverride);
        return;
      }
      // Snap to whole chips; walk down from initial count until it fits and is legible.
      const snapFor = (columns: number) => {
        const perColumn = Math.floor(available / columns);
        const chipsPerRow = Math.max(
          1,
          Math.floor((perColumn - CELL_CHROME + CHIP_GAP) / (chipWidth + CHIP_GAP)),
        );
        return { width: chipsPerRow * (chipWidth + CHIP_GAP) - CHIP_GAP + CELL_CHROME, chipsPerRow };
      };

      let columns = Math.min(
        MAX_INDICES_PER_PAGE,
        Math.max(MIN_INDICES_PER_PAGE, Math.floor(available / INDEX_COLUMN_WIDTH)),
      );
      while (
        columns > MIN_INDICES_PER_PAGE &&
        (snapFor(columns).width * columns > available || snapFor(columns).chipsPerRow < minChips)
      ) {
        columns -= 1;
      }
      setIndicesPerPage(columns);

      // Extra width past the last column goes to the index columns, not the
      // node column, or NODE_COLUMN_WIDTH balloons on wide screens.
      const snapped = snapFor(columns).width;
      const spare = Math.max(0, width - snapped * columns - nodeWidth);
      setIndexColumnWidth(snapped + Math.floor(spare / columns));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [nodeOverride, indexOverride, showShardSizes]);


  const unhealthyIndexNames = useMemo(() => {
    const set = new Set<string>();
    for (const shard of shards) {
      if (UNHEALTHY_SHARD_STATES.has(shard.state)) set.add(shard.index);
    }
    for (const idx of indices) {
      if (idx.health !== "green") set.add(idx.name);
    }
    return set;
  }, [shards, indices]);

  // Only non-zero counts render. "warn" marks a problem (yellow) rather than
  // work in progress (accent). A count of one is common — one shard moves at a
  // time under a throttle — so each label carries both forms.
  const statusNotes = useMemo(() => {
    return [
      { kind: "relocating", one: "relocating shard", many: "relocating shards", count: health.relocatingShards, warn: false },
      { kind: "initializing", one: "initializing shard", many: "initializing shards", count: health.initializingShards, warn: false },
      { kind: "unassigned", one: "unassigned shard", many: "unassigned shards", count: health.unassignedShards, warn: true },
      // No "N indices affected": it restates the shard counts above, and the
      // link beside them is what acting on it needs. No "unreplicated index"
      // either — a deliberate number_of_replicas: 0 is a choice, not a problem.
    ]
      .filter((note) => note.count > 0)
      .map((note) => ({ ...note, label: note.count === 1 ? note.one : note.many }));
  }, [health]);

  // Once the cluster recovers, the filter would leave an empty matrix and no
  // obvious way back, since its own row disappears along with the problem.
  useEffect(() => {
    if (onlyUnhealthy && unhealthyIndexNames.size === 0) setOnlyUnhealthy(false);
  }, [onlyUnhealthy, unhealthyIndexNames]);

  const indicesByName = useMemo(() => {
    const map = new Map<string, IndexSummary>();
    for (const idx of indices) map.set(idx.name, idx);
    return map;
  }, [indices]);

  // Pre-name-filter shards; determines options in the index MultiSelectFilter too.
  const preNameFilterShards = useMemo(() => {
    let result = showSystemIndices ? shards : shards.filter((s) => !isSystemIndex(s.index));
    // Opposite sense: restored shown by default; toggle narrows view to only restored.
    if (showRestoredIndices) {
      result = result.filter((s) => restoredIndexNames.has(s.index));
    }
    // Closed index shards are inert; always excluded unless toggle shows the index (empty column).
    result = result.filter((s) => indicesByName.get(s.index)?.status !== "close");
    if (onlyUnhealthy) {
      result = result.filter((s) => unhealthyIndexNames.has(s.index));
    }
    if (snapshotFilter !== "all") {
      const wantSnapshot = snapshotFilter === "with";
      result = result.filter((s) => !!indicesByName.get(s.index)?.hasSnapshot === wantSnapshot);
    }
    return result;
  }, [
    shards,
    showSystemIndices,
    showRestoredIndices,
    restoredIndexNames,
    indicesByName,
    onlyUnhealthy,
    unhealthyIndexNames,
    snapshotFilter,
  ]);

  const indexFilterOptions = useMemo(() => {
    const set = new Set<string>();
    for (const s of preNameFilterShards) set.add(s.index);
    return Array.from(set).sort((a, b) => compareNames(a, b));
  }, [preNameFilterShards]);

  const visibleShards = useMemo(() => {
    if (selectedIndexNames.size === 0) return preNameFilterShards;
    return preNameFilterShards.filter((s) => selectedIndexNames.has(s.index));
  }, [preNameFilterShards, selectedIndexNames]);

  const nodeFilterOptions = useMemo(
    () => nodes.map((n) => n.name).sort((a, b) => compareNames(a, b)),
    [nodes],
  );

  const stressByNode = useMemo(
    () => new Map(nodes.map((n) => [n.name, getNodeStress(n, health)])),
    [nodes, health],
  );
  const stressedNodeCount = useMemo(
    () => nodes.filter((n) => (stressByNode.get(n.name)?.level ?? "ok") !== "ok").length,
    [nodes, stressByNode],
  );

  const visibleNodes = useMemo(() => {
    const result = selectedNodeNames.size === 0 ? [...nodes] : nodes.filter((n) => selectedNodeNames.has(n.name));
    // _cat/nodes returns nodes in arbitrary (and shifting) order, so this
    // always sorts explicitly rather than showing arrival order.
    result.sort((a, b) => {
      if (highlightStressed) {
        const sa = stressByNode.get(a.name)?.score ?? 0;
        const sb = stressByNode.get(b.name)?.score ?? 0;
        if (sa !== sb) return sb - sa;
      }
      let cmp: number;
      if (nodeSortKey === "diskUsedPercent") {
        // Ties (e.g. several nodes at 0%) fall back to name so the order
        // stays stable rather than flipping between renders.
        cmp = a.diskUsedPercent - b.diskUsedPercent || compareNames(a.name, b.name);
      } else {
        cmp = compareNames(a.name, b.name);
      }
      return nodesAscending ? cmp : -cmp;
    });
    return result;
  }, [nodes, selectedNodeNames, nodeSortKey, nodesAscending, highlightStressed, stressByNode]);

  useEffect(() => {
    setPage(0);
  }, [showSystemIndices, showClosedIndices, showRestoredIndices, onlyUnhealthy, snapshotFilter, selectedIndexNames]);

  // Some ES/OpenSearch versions omit closed indices from `_cat/shards`;
  // others still report their rows. Either way, without this a closed index
  // would be untouchable from the matrix despite showing in indicesByName.
  const visibleClosedIndexNames = useMemo(() => {
    if (!showClosedIndices) return [];
    let result = indices.filter((idx) => idx.status === "close");
    if (!showSystemIndices) result = result.filter((idx) => !isSystemIndex(idx.name));
    if (showRestoredIndices) result = result.filter((idx) => restoredIndexNames.has(idx.name));
    if (onlyUnhealthy) result = result.filter((idx) => unhealthyIndexNames.has(idx.name));
    if (snapshotFilter !== "all") {
      const wantSnapshot = snapshotFilter === "with";
      result = result.filter((idx) => idx.hasSnapshot === wantSnapshot);
    }
    if (selectedIndexNames.size > 0) result = result.filter((idx) => selectedIndexNames.has(idx.name));
    return result.map((idx) => idx.name);
  }, [
    indices,
    showClosedIndices,
    showSystemIndices,
    showRestoredIndices,
    restoredIndexNames,
    onlyUnhealthy,
    unhealthyIndexNames,
    snapshotFilter,
    selectedIndexNames,
  ]);

  const allIndexNames = useMemo(() => {
    const set = new Set<string>();
    for (const shard of visibleShards) set.add(shard.index);
    for (const name of visibleClosedIndexNames) set.add(name);
    const result = Array.from(set);
    result.sort((a, b) => {
      let cmp: number;
      if (indexSortKey === "storeSizeBytes") {
        const av = indicesByName.get(a)?.storeSizeBytes ?? 0;
        const bv = indicesByName.get(b)?.storeSizeBytes ?? 0;
        cmp = av - bv || compareNames(a, b);
      } else {
        cmp = compareNames(a, b);
      }
      return indicesAscending ? cmp : -cmp;
    });
    return result;
  }, [visibleShards, visibleClosedIndexNames, indicesByName, indexSortKey, indicesAscending]);

  const pageCount = Math.max(1, Math.ceil(allIndexNames.length / indicesPerPage));
  const clampedPage = Math.min(page, pageCount - 1);
  const paginationNeeded = allIndexNames.length > indicesPerPage;

  useEffect(() => {
    if (page !== clampedPage) setPage(clampedPage);
  }, [page, clampedPage]);

  const indexNames = useMemo(
    () => allIndexNames.slice(clampedPage * indicesPerPage, (clampedPage + 1) * indicesPerPage),
    [allIndexNames, clampedPage, indicesPerPage],
  );

  // Ghosts always fill the row out to indicesPerPage, even on a short last
  // page or an empty filter result — a partial row left the table narrower
  // (and visually different) than any full one.
  const ghostColumnCount = Math.max(0, indicesPerPage - indexNames.length);
  const effectiveNodeColumnWidth = nodeColumnWidth;

  const shardsByCell = useMemo(() => {
    const map = new Map<string, ShardCell[]>();
    const push = (key: string, entry: ShardCell) => {
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(entry);
    };
    for (const shard of visibleShards) {
      push(cellKey(shard.node || UNASSIGNED_ROW, shard.index), { shard, ghost: false });
      // _cat/shards only returns the source row for a shard in flight, so the
      // destination cell would stay empty and the move look targetless.
      // Mirror a non-draggable ghost there instead.
      if (shard.relocatingTo) {
        push(cellKey(shard.relocatingTo, shard.index), { shard, ghost: true });
      }
    }
    for (const list of map.values()) {
      list.sort(
        (a, b) =>
          a.shard.shard - b.shard.shard ||
          Number(b.shard.primary) - Number(a.shard.primary) ||
          Number(a.ghost) - Number(b.ghost),
      );
    }
    return map;
  }, [visibleShards]);

  // An unassigned shard has no node to sit under, so without a dedicated row
  // (as cerebro gives it) the state that most needs showing is invisible.
  const hasUnassigned = useMemo(
    () => visibleShards.some((s) => !s.node),
    [visibleShards],
  );

  const selected = selectedIndex ? indicesByName.get(selectedIndex) : undefined;

  useEffect(() => {
    shardsByKey.current.clear();
    for (const shard of shards) {
      shardsByKey.current.set(shardKey(shard), shard);
    }
  }, [shards]);

  useEffect(() => {
    if (viewMode !== "matrix" || !canRelocate) return;

    const sortables: Sortable[] = [];

    for (const el of cellRefs.current.values()) {
      if (!el) continue;
      // Grouped per index, not one group for the whole board: shard numbering
      // is independent per index, so there is no such shard to relocate into
      // another index's column.
      const sortable = Sortable.create(el, {
        draggable: "[data-shard-key]",
        group: `shards-${el.dataset.indexName}`,
        animation: 150,
        ghostClass: styles.shardChipGhost,
        onEnd: (evt: SortableEvent) => {
          justDraggedRef.current = true;
          setTimeout(() => {
            justDraggedRef.current = false;
          }, 0);

          // SortableJS mutates the DOM directly on drop, behind React's back.
          // Undo it immediately and let onRelocate -> refresh drive the
          // re-render, or reconciliation crashes on removeChild once new data
          // arrives against a DOM React no longer recognizes.
          if (evt.from !== evt.to) {
            const referenceNode = evt.from.children[evt.oldIndex ?? 0] ?? null;
            evt.from.insertBefore(evt.item, referenceNode);
          } else if (evt.oldIndex !== evt.newIndex) {
            const referenceNode = evt.from.children[evt.oldIndex ?? 0] ?? null;
            evt.from.insertBefore(evt.item, referenceNode);
          }

          const key = evt.item.dataset.shardKey;
          const toNode = evt.to.dataset.nodeName;
          if (!key || !toNode) return;
          const shard = shardsByKey.current.get(key);
          if (shard && shard.node !== toNode) {
            onRelocate(shard, toNode);
          }
        },
      });
      sortables.push(sortable);
    }

    return () => {
      for (const s of sortables) s.destroy();
    };
    // The matrix remounts on view changes even when its rows and columns are unchanged.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleNodes.map((n) => n.name).join(","), indexNames.join(","), onRelocate, canRelocate, viewMode]);

  return (
    <div className={styles.wrapper} ref={containerRef}>
      <div className={styles.header}>
        <span className={styles.title}>Shard allocation</span>
        <div className={styles.headerRight}>
          {unassignedPrimaries.length > 0 && (
            <button
              type="button"
              className={styles.recoverButton}
              onClick={() => setConfirmedPlan(plan)}
              disabled={!can("index:recover")}
              data-tooltip={can("index:recover") ? undefined : "Requires the index:recover permission"}
              data-tooltip-pos="below"
              data-tooltip-align="end"
            >
              Recover {unassignedPrimaries.length} unassigned {plural(unassignedPrimaries.length, "primary", "primaries")} (data loss)
            </button>
          )}
          {snapshotCache && (
            <button
              type="button"
              className={styles.syncPill}
              onClick={() => {
                setRefreshingSnapshotCache(true);
                onRefreshSnapshotCache()
                  .catch(() => {})
                  .finally(() => setRefreshingSnapshotCache(false));
              }}
              disabled={refreshingSnapshotCache}
              data-tooltip={`Click to refresh snapshot backup status.\nLast sync: ${formatRefreshedAt(snapshotCache.refreshedAt)}.`}
              data-tooltip-align="end"
            >
              {refreshingSnapshotCache ? "Syncing snapshots…" : `Snapshots · ${formatRefreshedAt(snapshotCache.refreshedAt)} ↻`}
            </button>
          )}
        </div>
      </div>

      <div className={styles.toolbar} data-e2e="overview-toolbar">
        <MultiSelectFilter
          placeholder="Filter nodes…"
          options={nodeFilterOptions}
          selected={selectedNodeNames}
          onChange={setSelectedNodeNames}
        />
        <MultiSelectFilter
          placeholder="Filter indices…"
          options={indexFilterOptions}
          selected={selectedIndexNames}
          onChange={setSelectedIndexNames}
        />

        <div className={styles.snapshotFilterGroup} role="group" aria-label="Snapshot filter">
          {(
            [
              { value: "all", label: "All" },
              { value: "with", label: "Backed up" },
              { value: "without", label: "No backup" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.value}
              type="button"
              aria-pressed={snapshotFilter === opt.value}
              className={snapshotFilter === opt.value ? styles.snapshotFilterButtonActive : styles.snapshotFilterButton}
              onClick={() => setSnapshotFilter(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className={styles.pillGroup}>
          <button
            type="button"
            aria-pressed={showSystemIndices}
            className={showSystemIndices ? styles.filterPillActive : styles.filterPill}
            onClick={() => setShowSystemIndices((v) => !v)}
          >
            System
          </button>
          <button
            type="button"
            aria-pressed={showClosedIndices}
            className={showClosedIndices ? styles.filterPillActive : styles.filterPill}
            onClick={() => setShowClosedIndices((v) => !v)}
          >
            Closed
          </button>
          <button
            type="button"
            aria-pressed={showRestoredIndices}
            className={showRestoredIndices ? styles.filterPillActive : styles.filterPill}
            onClick={() => setShowRestoredIndices((v) => !v)}
          >
            Restored
          </button>
          <button
            type="button"
            aria-pressed={highlightStressed}
            className={highlightStressed ? styles.overloadedPillActive : styles.filterPill}
            onClick={() => setHighlightStressed((v) => !v)}
            data-tooltip="Pin nodes exceeding disk, heap, or CPU thresholds first"
          >
            Overloaded{stressedNodeCount > 0 ? ` · ${stressedNodeCount}` : ""}
          </button>
          {viewMode === "table" && (
            <button
              type="button"
              aria-pressed={groupByPrefix}
              className={groupByPrefix ? styles.filterPillActive : styles.filterPill}
              onClick={() => setGroupByPrefix((v) => !v)}
              data-tooltip="Collapse daily/rollover indices by prefix"
            >
              Group
            </button>
          )}
          <button
            type="button"
            aria-pressed={showShardSizes}
            className={showShardSizes ? styles.filterPillActive : styles.filterPill}
            onClick={() => setShowShardSizes((v) => !v)}
            data-tooltip="Show shard size inside chips"
          >
            Shard sizes
          </button>
        </div>

        <div className={styles.sortInline}>
          <SortControl
            label="Indices"
            value={indexSortKey}
            options={[
              { value: "storeSizeBytes", label: "Size" },
              { value: "name", label: "Name" },
            ]}
            onChangeKey={(v) => setIndexSortKey(v as "name" | "storeSizeBytes")}
            ascending={indicesAscending}
            onToggleDirection={() => setIndicesAscending((prev) => !prev)}
          />
          <SortControl
            label="Nodes"
            value={nodeSortKey}
            options={[
              { value: "name", label: "Name" },
              { value: "diskUsedPercent", label: "Disk" },
            ]}
            onChangeKey={(v) => setNodeSortKey(v as "name" | "diskUsedPercent")}
            ascending={nodesAscending}
            onToggleDirection={() => setNodesAscending((prev) => !prev)}
          />
          {/* Always in the layout: it appears with the first active filter, and a
              slot that grew then would shift the sort controls beside it. */}
          <button
            type="button"
            className={hasActiveFilters ? styles.resetButton : `${styles.resetButton} ${styles.resetButtonIdle}`}
            onClick={clearFilters}
            tabIndex={hasActiveFilters ? undefined : -1}
            aria-hidden={hasActiveFilters ? undefined : true}
          >
            × Reset
          </button>
        </div>

        {!phone && (
          <div className={styles.viewGroup}>
          <div className={styles.viewSwitcher} role="group" aria-label="Layout view">
            <button
              type="button"
              aria-pressed={viewMode === "table"}
              className={viewMode === "table" ? styles.viewButtonActive : styles.viewButton}
              onClick={() => setViewMode("table")}
            >
              Table
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "matrix"}
              className={viewMode === "matrix" ? styles.viewButtonActive : styles.viewButton}
              onClick={() => setViewMode("matrix")}
            >
              Matrix
            </button>
          </div>
            {viewMode === "matrix" && (
              <div
                className={`${styles.pager} ${paginationNeeded ? "" : styles.pagerIdle}`}
                data-e2e="matrix-pager"
                aria-hidden={!paginationNeeded}
              >
                <button
                  type="button"
                  className={styles.pageButton}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  disabled={clampedPage === 0 || !paginationNeeded}
                  tabIndex={paginationNeeded ? undefined : -1}
                  aria-label="Previous indices"
                >
                  ←
                </button>
                <span className={styles.pageInfo}>
                  Indices {allIndexNames.length === 0 ? 0 : clampedPage * indicesPerPage + 1}–
                  {Math.min(allIndexNames.length, (clampedPage + 1) * indicesPerPage)} of {allIndexNames.length}
                </span>
                <button
                  type="button"
                  className={styles.pageButton}
                  onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                  disabled={clampedPage >= pageCount - 1 || !paginationNeeded}
                  tabIndex={paginationNeeded ? undefined : -1}
                  aria-label="Next indices"
                >
                  →
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {statusNotes.length > 0 && (
        <div className={styles.tableStatusBar}>
          {statusNotes.map((note) => (
            <span key={note.label} className={`${styles.stateNote} ${STATE_NOTE_CLASS[note.kind]}`}>
              {/* The chip's own look in miniature: colour alone does not tell the states apart. */}
              <span className={styles.stateSwatch} aria-hidden="true" />
              {note.count} {note.label}
            </span>
          ))}
          {(unhealthyIndexNames.size > 0 || onlyUnhealthy) && (
            <button
              type="button"
              className={styles.affectedLink}
              onClick={() => setOnlyUnhealthy((prev) => !prev)}
            >
              {onlyUnhealthy ? "show all indices" : "show only affected indices"}
            </button>
          )}
        </div>
      )}

      {viewMode === "table" ? (
        <IndexFirstTable
          health={health}
          nodes={visibleNodes}
          indexNames={allIndexNames}
          indicesByName={indicesByName}
          shardsByCell={shardsByCell}
          shards={shards}
          hasUnassigned={hasUnassigned}
          canRelocate={canRelocate}
          groupByPrefix={groupByPrefix}
          showShardSizes={showShardSizes}
          highlightStressed={highlightStressed}
          activeIndex={selectedIndex}
          onSelectIndex={setSelectedIndex}
          onSelectCoverage={setCoverageIndex}
          onSelectShard={(shard) => setSelectedShard({ shard })}
          onContextMenuShard={(x, y, shard, ghost) => setContextMenu({ x, y, shard, ghost })}
          onRelocate={onRelocate}
        />
      ) : (
        <>
          <div className={styles.tableScroll} ref={tableScrollRef}>
        <table
          ref={matrixTableRef}
          className={styles.matrix}
          style={indexOverride !== undefined ? { width: 0 } : undefined}
        >
          <thead>
            <tr>
              <th className={styles.cornerHeader} style={{ width: effectiveNodeColumnWidth }}>
                Node
                <ColumnResizer
                  column="node"
                  label="Node"
                  min={NODE_COLUMN_LIMITS[0]}
                  max={NODE_COLUMN_LIMITS[1]}
                  width={effectiveNodeColumnWidth}
                  onCommit={commitColumn}
                />
              </th>
              {indexNames.map((name) => {
                const info = indicesByName.get(name);
                return (
                  <th
                    key={name}
                    className={`${styles.indexHeader} ${name === selectedIndex ? styles.indexHeaderActive : ""}`}
                    style={{ width: indexColumnWidth }}
                    aria-current={name === selectedIndex ? "true" : undefined}
                    data-matrix-col=""
                  >
                    <div className={styles.indexHeaderTop}>
                      {info && (
                        <button
                          type="button"
                          className={info.hasSnapshot ? styles.snapshotDotOk : styles.snapshotDotMissing}
                          data-tooltip={
                            info.hasSnapshot ? "Backed up — click for details" : "Not backed up"
                          }
                          aria-label={
                            info.hasSnapshot
                              ? `${name} is held by a successful snapshot — click to see which`
                              : `${name} is not held by any successful snapshot`
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            setCoverageIndex(name);
                          }}
                        >
                          {/* Shape as well as colour: red and green of the
                              same lightness are indistinguishable under
                              deuteranomaly (WCAG 1.4.1). */}
                          {info.hasSnapshot ? "✓" : "–"}
                        </button>
                      )}
                      <div className={styles.indexHeaderButtonWrap}>
                        <button className={styles.indexHeaderButton} onClick={() => setSelectedIndex(name)}>
                          <TruncatedName name={name} stacked />
                        </button>
                      </div>
                    </div>
                    {info?.serviceIndex && (
                      <div className={styles.indexHeaderMeta}>
                        <span className={styles.serviceBadge}>Cerebra</span>
                      </div>
                    )}
                    {info && info.status === "close" && (
                      <div className={styles.indexHeaderMeta}>closed</div>
                    )}
                    {info && info.status !== "close" && (
                      <div className={styles.indexHeaderMeta} data-tooltip={metaTooltip(info)}>
                        {isUnparsed(info.unparsed, "storeSizeBytes") ? <UnparsedValue /> : info.storeSize} ·{" "}
                        {isUnparsed(info.unparsed, "primary") ? <UnparsedValue /> : info.primary}p/
                        {isUnparsed(info.unparsed, "replica") ? <UnparsedValue /> : info.replica}r
                      </div>
                    )}
                    <ColumnResizer
                      column="index"
                      label={`${name} (every index)`}
                      min={INDEX_COLUMN_LIMITS[0]}
                      max={INDEX_COLUMN_LIMITS[1]}
                      width={indexColumnWidth}
                      onLive={liveIndexWidth}
                      onCommit={commitColumn}
                    />
                  </th>
                );
              })}
              {Array.from({ length: ghostColumnCount }).map((_, i) => (
                <th
                  key={`ghost-${i}`}
                  className={styles.indexHeaderGhost}
                  style={{ width: indexColumnWidth }}
                  data-matrix-col=""
                >
                  <div className={styles.indexHeaderTop} style={{ visibility: "hidden" }}>
                    <span className={styles.snapshotDotOk}>✓</span>
                    <div className={styles.indexHeaderButtonWrap}>
                      {/* disabled, not aria-hidden: a focusable child under
                          aria-hidden is unreachable for assistive tech but
                          still focusable by click/Tab, which is invalid ARIA. */}
                      <button className={styles.indexHeaderButton} disabled>
                        placeholder
                      </button>
                    </div>
                  </div>
                  <div className={styles.indexHeaderMeta} style={{ visibility: "hidden" }}>
                    placeholder · 0p/0r
                  </div>
                </th>
              ))}
            </tr>

            {/* Unassigned shards belong to no node, so this row is the only place a
                nodes x indices grid can show them under their own index. The
                counts and the "affected only" link live in the status bar above. */}
            {hasUnassigned && (
              <tr className={styles.statusRow}>
                <th scope="row" className={styles.statusCell}>
                  <span className={`${styles.stateNote} ${styles.stateUnassigned}`}>
                    <span className={styles.stateSwatch} aria-hidden="true" />
                    Unassigned
                  </span>
                </th>
                {indexNames.map((indexName) => {
                  const cells = shardsByCell.get(cellKey(UNASSIGNED_ROW, indexName)) ?? [];
                  return (
                    <td key={indexName} className={styles.statusShardCell}>
                      <div className={styles.chipStack}>
                        {cells.map((cell) => (
                          <ShardChip
                            key={shardKey(cell.shard)}
                            cell={cell}
                            showSize={showShardSizes}
                            onSelect={() => setSelectedShard({ shard: cell.shard })}
                            onContextMenu={(x, y) => setContextMenu({ x, y, shard: cell.shard, ghost: cell.ghost })}
                          />
                        ))}
                      </div>
                    </td>
                  );
                })}
                {Array.from({ length: ghostColumnCount }).map((_, i) => (
                  <td key={`ghost-${i}`} className={styles.cellGhost} />
                ))}
              </tr>
            )}
          </thead>
          <tbody>
            {visibleNodes.map((node) => {
              const stress = highlightStressed ? stressByNode.get(node.name) : undefined;
              const metrics = getNodeMetrics(node, health);
              const rowClass =
                stress?.level === "danger"
                  ? styles.nodeRowDanger
                  : stress?.level === "warn"
                    ? styles.nodeRowWarn
                    : undefined;
              return (
              <tr key={node.name} className={rowClass}>
                <td className={styles.nodeHeaderCell}>
                  <div className={styles.nodeName}>
                    <TruncatedName name={node.name} tooltip={nodeTooltip(node)} />
                    {stress?.reason && (
                      <span
                        data-e2e="stress-badge"
                        className={
                          stress.level === "danger" ? styles.rowStressDanger : styles.rowStressWarn
                        }
                      >
                        {stress.reason}
                      </span>
                    )}
                    {metrics.waiting && <WaitingMarker />}
                    <span className={styles.nodeShards}>{node.shards} {plural(node.shards, "shard", "shards")}</span>
                  </div>
                  <NodeMiniBars node={node} metrics={metrics} />
                </td>
                {indexNames.map((indexName) => {
                  const key = cellKey(node.name, indexName);
                  return (
                    <td key={indexName} className={styles.cell}>
                      <div
                        className={styles.chipStack}
                        data-node-name={node.name}
                        data-index-name={indexName}
                        ref={(el) => {
                          if (el) cellRefs.current.set(key, el);
                          else cellRefs.current.delete(key);
                        }}
                      >
                        {(shardsByCell.get(key) ?? []).map((cell) => (
                          <ShardChip
                            serviceIndex={indicesByName.get(indexName)?.serviceIndex}
                            key={`${shardKey(cell.shard)}${cell.ghost ? "::ghost" : ""}`}
                            cell={cell}
                            showSize={showShardSizes}
                            onSelect={() => {
                              if (justDraggedRef.current) return;
                              setSelectedShard({ shard: cell.shard });
                            }}
                            onContextMenu={(x, y) => setContextMenu({ x, y, shard: cell.shard, ghost: cell.ghost })}
                          />
                        ))}
                      </div>
                    </td>
                  );
                })}
                {Array.from({ length: ghostColumnCount }).map((_, i) => (
                  <td key={`ghost-${i}`} className={styles.cellGhost} />
                ))}
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>
        </>
      )}

      {contextMenu && (
        <ShardContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          shard={contextMenu.shard}
          serviceIndex={indicesByName.get(contextMenu.shard.index)?.serviceIndex}
          ghost={contextMenu.ghost}
          nodes={nodes}
          occupiedNodes={
            new Set(
              shards
                .filter((s) => s.index === contextMenu.shard.index && s.shard === contextMenu.shard.shard && s.node)
                .flatMap((s) => (s.relocatingTo ? [s.node, s.relocatingTo] : [s.node])),
            )
          }
          canRelocate={canRelocate}
          onInspect={() => setSelectedShard({ shard: contextMenu.shard })}
          onRelocate={(toNode) => onRelocate(contextMenu.shard, toNode)}
          onClose={() => setContextMenu(null)}
        />
      )}

      {selectedShard && (
        <ShardPopover
          host={host}
          shard={selectedShard.shard}
          serviceIndex={indicesByName.get(selectedShard.shard.index)?.serviceIndex}
          onClose={() => setSelectedShard(null)}
          onCancelled={onShardCancelled}
        />
      )}

      {selected && (
        <IndexDetailDrawer
          key={selected.name}
          host={host}
          index={selected}
          onClose={() => setSelectedIndex(null)}
          onCloseIndex={onCloseIndex}
          onOpenIndex={onOpenIndex}
          onDeleteIndex={onDeleteIndex}
          onRefreshIndex={onRefreshIndex}
          onFlushIndex={onFlushIndex}
          onForceMergeIndex={onForceMergeIndex}
          onClearCacheIndex={onClearCacheIndex}
          onRecoverUnassigned={onRecoverUnassigned}
          onOpenSettings={() => {
            setSelectedIndex(null);
            setSettingsIndex(selected.name);
          }}
        />
      )}

      {settingsIndex && (
        <IndexSettingsModal
          host={host}
          indexName={settingsIndex}
          serviceIndex={indicesByName.get(settingsIndex)?.serviceIndex}
          onClose={() => setSettingsIndex(null)}
        />
      )}

      {coverageIndex && (
        <SnapshotCoveragePopover host={host} index={coverageIndex} onClose={() => setCoverageIndex(null)} />
      )}

      {confirmedPlan && (
        <RecoverUnassignedModal
          scope="cluster"
          shards={confirmedPlan.shards}
          onConfirm={() => {
            setConfirmedPlan(null);
            onRecoverUnassigned(confirmedPlan.revision);
          }}
          onCancel={() => setConfirmedPlan(null)}
        />
      )}
    </div>
  );
}
