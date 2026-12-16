import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Sortable, { type SortableEvent } from "sortablejs";
import type { ClusterHealth, IndexSummary, NodeSummary, ShardInfo } from "../api/types";
import { compareNames, formatBytesShort } from "../format";
import { extractIndexPrefix, getNodeStress } from "../indexPrefix";
import { COLUMN_LIMITS, nodeColumnKey, useIndexColumnWidths } from "../hooks/useIndexColumnWidths";
import { useViewportClass } from "../styles/breakpoints";
import { getNodeMetrics, type NodeMetric } from "../nodeMetrics";
import { isUnparsed } from "../unparsed";
import { ColumnResizer } from "./ColumnResizer";
import { IndexCardList } from "./IndexCardList";
import { TruncatedName } from "./TruncatedName";
import { UnparsedValue } from "./UnparsedValue";
import { WaitingMarker } from "./WaitingMarker";
import matrix from "./ShardBoard.module.css";
import styles from "./IndexFirstTable.module.css";

type ShardCell = { shard: ShardInfo; ghost: boolean };

// Node columns share whatever the fixed columns leave, never below this: wide
// enough for the two lines of readings, and two of them still fit next to a
// capped Index at 768px.
const NODE_MIN_WIDTH = 120;
const METRIC_WIDTH = 76;
const UNASSIGNED_WIDTH = 112;

interface Props {
  health: ClusterHealth;
  nodes: NodeSummary[];
  indexNames: string[];
  indicesByName: Map<string, IndexSummary>;
  shardsByCell: Map<string, ShardCell[]>;
  shards: ShardInfo[];
  hasUnassigned: boolean;
  canRelocate: boolean;
  groupByPrefix: boolean;
  showShardSizes: boolean;
  highlightStressed: boolean;
  /** Index whose details panel is open: its row stays highlighted. */
  activeIndex: string | null;
  onSelectIndex: (name: string) => void;
  onSelectCoverage: (name: string) => void;
  onSelectShard: (shard: ShardInfo) => void;
  onContextMenuShard: (x: number, y: number, shard: ShardInfo, ghost: boolean) => void;
  onRelocate: (shard: ShardInfo, toNode: string) => void;
}

const UNASSIGNED_ROW = "\u0000unassigned";

function cellKey(node: string, index: string) {
  return `${node}\u0000${index}`;
}

function shardKey(s: ShardInfo) {
  return `${s.index}::${s.shard}::${s.primary ? "p" : "r"}`;
}

function healthDotClass(info?: IndexSummary): string {
  if (!info || info.status === "close") return styles.healthClosed;
  if (info.health === "red") return styles.healthRed;
  if (info.health === "yellow") return styles.healthYellow;
  return styles.healthGreen;
}

function barFillClass(percent: number, warnAt: number, dangerAt: number): string {
  if (percent >= dangerAt) return styles.diskFillDanger;
  if (percent >= warnAt) return styles.diskFillWarn;
  return styles.diskFill;
}

function levelClass(metric: NodeMetric): string {
  return metric.level === "danger" ? styles.levelDanger : metric.level === "warn" ? styles.levelWarn : "";
}

function NodeMetricText({ label, metric, children }: { label: string; metric: NodeMetric; children?: ReactNode }) {
  return (
    <span className={`${styles.nodeMetric} ${levelClass(metric)}`} data-metric={label} data-level={metric.level}>
      <span className={styles.nodeMetricLabel}>{label}</span> {metric.label}
      {children}
    </span>
  );
}

interface TableGroup {
  prefix: string;
  indices: string[];
  totalBytes: number;
  totalDocs: number;
  backedUpCount: number;
  worstHealth: "green" | "yellow" | "red";
}

type RenderEntry = { kind: "index"; name: string } | { kind: "group"; group: TableGroup };

/** The order ShardBoard sorted indexNames by (it does not pass it down): by
 *  size when the sizes run monotonically, else by name; direction from the ends. */
function inferSort(names: string[], sizeOf: (name: string) => number): { by: "size" | "name"; dir: 1 | -1 } {
  if (names.length >= 2) {
    const sizes = names.map(sizeOf);
    const asc = sizes.every((v, i) => i === 0 || v >= sizes[i - 1]);
    const desc = sizes.every((v, i) => i === 0 || v <= sizes[i - 1]);
    if ((asc || desc) && sizes[0] !== sizes[sizes.length - 1]) return { by: "size", dir: asc ? 1 : -1 };
  }
  const dir = names.length >= 2 && compareNames(names[0], names[names.length - 1]) > 0 ? -1 : 1;
  return { by: "name", dir };
}

export function IndexFirstTable({
  health,
  nodes,
  indexNames,
  indicesByName,
  shardsByCell,
  shards,
  hasUnassigned,
  canRelocate,
  groupByPrefix,
  showShardSizes,
  highlightStressed,
  activeIndex,
  onSelectIndex,
  onSelectCoverage,
  onSelectShard,
  onContextMenuShard,
  onRelocate,
}: Props) {
  const phone = useViewportClass() === "phone";
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const compactNodes = nodes.length > 8;
  const tableRef = useRef<HTMLTableElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { widths, nodeWidth, unassignedWidth, moreRight, commit } = useIndexColumnWidths({
    tableRef,
    scrollRef,
    measureKey: `${groupByPrefix}|${compactNodes}|${[...expandedGroups].join(",")}|${indexNames.join("\n")}`,
    metricWidth: METRIC_WIDTH,
  });
  const unassignedColumnWidth = unassignedWidth(UNASSIGNED_WIDTH);
  const tableMinWidth =
    widths.index +
    widths.size +
    widths.shards +
    nodes.reduce((sum, node) => sum + (nodeWidth(node.name) ?? NODE_MIN_WIDTH), 0) +
    (hasUnassigned ? unassignedColumnWidth : 0);
  // Node columns without a dragged width share what is left. Once every one
  // has its own, width 0 lets the fixed layout make the table exactly as wide
  // as its columns, instead of stretching them all to fill the card.
  const everyColumnSet = nodes.length > 0 && nodes.every((node) => nodeWidth(node.name) !== undefined);
  const stressByNode = useMemo(
    () => new Map(nodes.map((n) => [n.name, getNodeStress(n, health)])),
    [nodes, health],
  );
  const lastStressedIdx = useMemo(() => {
    if (!highlightStressed) return -1;
    let idx = -1;
    nodes.forEach((n, i) => {
      if ((stressByNode.get(n.name)?.level ?? "ok") !== "ok") idx = i;
    });
    return idx;
  }, [highlightStressed, nodes, stressByNode]);
  const cellRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const shardsByKey = useRef<Map<string, ShardInfo>>(new Map());
  const justDraggedRef = useRef(false);

  const maxShardBytes = useMemo(() => {
    let max = 0;
    for (const s of shards) {
      const b = s.storeBytes ?? 0;
      if (b > max) max = b;
    }
    return max;
  }, [shards]);

  useEffect(() => {
    shardsByKey.current.clear();
    for (const s of shards) shardsByKey.current.set(shardKey(s), s);
  }, [shards]);

  const entries = useMemo<RenderEntry[]>(() => {
    if (!groupByPrefix) {
      return indexNames.map((name) => ({ kind: "index", name }));
    }
    const bucket = new Map<string, string[]>();
    const prefixOf = new Map<string, string | null>();
    for (const name of indexNames) {
      const prefix = extractIndexPrefix(name);
      prefixOf.set(name, prefix);
      if (prefix) {
        const list = bucket.get(prefix) ?? [];
        list.push(name);
        bucket.set(prefix, list);
      }
    }

    const emittedGroups = new Set<string>();
    const out: RenderEntry[] = [];
    for (const name of indexNames) {
      const prefix = prefixOf.get(name);
      const members = prefix ? bucket.get(prefix) : undefined;
      if (!prefix || !members || members.length < 2) {
        out.push({ kind: "index", name });
        continue;
      }
      if (emittedGroups.has(prefix)) continue;
      emittedGroups.add(prefix);

      let totalBytes = 0;
      let totalDocs = 0;
      let backedUpCount = 0;
      let worstHealth: "green" | "yellow" | "red" = "green";
      for (const m of members) {
        const info = indicesByName.get(m);
        if (!info) continue;
        totalBytes += info.storeSizeBytes;
        totalDocs += info.docsCount;
        if (info.hasSnapshot) backedUpCount += 1;
        if (info.health === "red") worstHealth = "red";
        else if (info.health === "yellow" && worstHealth === "green") worstHealth = "yellow";
      }
      out.push({
        kind: "group",
        group: { prefix, indices: members, totalBytes, totalDocs, backedUpCount, worstHealth },
      });
    }
    // A group stands where its own value falls under the chosen sort (total
    // size, or its prefix), not where its first member happened to land.
    const { by, dir } = inferSort(indexNames, (n) => indicesByName.get(n)?.storeSizeBytes ?? 0);
    const rank = (e: RenderEntry) =>
      by === "size"
        ? e.kind === "group"
          ? e.group.totalBytes
          : (indicesByName.get(e.name)?.storeSizeBytes ?? 0)
        : 0;
    const label = (e: RenderEntry) => (e.kind === "group" ? e.group.prefix : e.name);
    return out
      .map((e, i) => ({ e, i }))
      .sort((a, b) => dir * (by === "size" ? rank(a.e) - rank(b.e) || compareNames(label(a.e), label(b.e)) : compareNames(label(a.e), label(b.e))) || a.i - b.i)
      .map(({ e }) => e);
  }, [groupByPrefix, indexNames, indicesByName]);

  const expandedKey = Array.from(expandedGroups).sort().join(",");
  const nodeKey = nodes.map((n) => n.name).join(",");
  const idxKey = indexNames.join(",");

  useEffect(() => {
    if (!canRelocate) return;
    const sortables: Sortable[] = [];
    for (const el of cellRefs.current.values()) {
      if (!el) continue;
      const sortable = Sortable.create(el, {
        draggable: "[data-shard-key]",
        group: `table-shards-${el.dataset.indexName}`,
        animation: 150,
        ghostClass: styles.chipGhost,
        onEnd: (evt: SortableEvent) => {
          justDraggedRef.current = true;
          setTimeout(() => {
            justDraggedRef.current = false;
          }, 0);
          if (evt.from !== evt.to || evt.oldIndex !== evt.newIndex) {
            const refNode = evt.from.children[evt.oldIndex ?? 0] ?? null;
            evt.from.insertBefore(evt.item, refNode);
          }
          const key = evt.item.dataset.shardKey;
          const toNode = evt.to.dataset.nodeName;
          if (!key || !toNode) return;
          const shard = shardsByKey.current.get(key);
          if (shard && shard.node !== toNode) onRelocate(shard, toNode);
        },
      });
      sortables.push(sortable);
    }
    return () => {
      for (const s of sortables) s.destroy();
    };
  }, [canRelocate, nodeKey, idxKey, groupByPrefix, expandedKey, onRelocate]);

  function toggleGroup(prefix: string) {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(prefix)) next.delete(prefix);
      else next.add(prefix);
      return next;
    });
  }

  function renderChip(cell: ShardCell) {
    const { shard, ghost } = cell;
    const draggable = !indicesByName.get(shard.index)?.serviceIndex && !ghost && Boolean(shard.node);
    const kind = shard.primary ? "primary" : "replica";
    const bytes = shard.storeBytes ?? 0;
    const sizeText = bytes > 0 ? formatBytesShort(bytes) : "";
    const heavy = maxShardBytes > 0 && bytes / maxShardBytes >= 0.6;
    const title = `Shard ${shard.shard} · ${shard.state} (${kind})${sizeText ? ` · ${sizeText}` : ""}`;

    return (
      <div
        key={`${shardKey(shard)}${ghost ? "::ghost" : ""}`}
        className={`${styles.chip} ${shard.primary ? styles.chipPrimary : styles.chipReplica} ${shard.state === "RELOCATING" ? matrix.shardChipRelocating : ""} ${shard.state === "INITIALIZING" ? matrix.shardChipInitializing : ""} ${ghost ? matrix.shardChipGhost : ""} ${!shard.node ? matrix.shardChipUnassigned : ""} ${showShardSizes ? styles.chipWide : ""} ${heavy && shard.primary ? styles.chipHeavy : ""}`}
        data-shard-key={draggable ? shardKey(shard) : undefined}
        data-tooltip={title}
        role="button"
        tabIndex={0}
        aria-label={title}
        onClick={() => {
          if (justDraggedRef.current) return;
          onSelectShard(shard);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onContextMenuShard(e.clientX, e.clientY, shard, ghost);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelectShard(shard);
          } else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            onContextMenuShard(r.left, r.bottom + 4, shard, ghost);
          }
        }}
      >
        <span className={styles.chipNum}>{shard.shard}</span>
        {showShardSizes && sizeText && <span className={styles.chipSize}>{sizeText}</span>}
      </div>
    );
  }

  function renderIndexRow(name: string, nested = false) {
    const info = indicesByName.get(name);
    return (
      <tr
        key={name}
        className={`${nested ? styles.nestedRow : styles.indexRow} ${name === activeIndex ? styles.activeRow : ""}`}
        aria-current={name === activeIndex ? "true" : undefined}
      >
        <td className={`${styles.indexCell} ${nested ? styles.indexCellNested : ""}`}>
          <div className={styles.indexIdentity}>
            <span className={`${styles.healthDot} ${healthDotClass(info)}`} aria-hidden="true" />
            {info && (
              <button
                type="button"
                className={info.hasSnapshot ? styles.snapOk : styles.snapNone}
                data-tooltip={info.hasSnapshot ? "Backed up — click for details" : "No snapshot"}
                aria-label={info.hasSnapshot ? `${name} is backed up` : `${name} has no snapshot`}
                onClick={() => onSelectCoverage(name)}
              >
                {info.hasSnapshot ? "✓" : "–"}
              </button>
            )}
            <button
              type="button"
              className={styles.indexNameButton}
              data-index-label={name}
              onClick={() => onSelectIndex(name)}
            >
              <TruncatedName name={name} />
            </button>
            {info?.serviceIndex && <span className={matrix.serviceBadge}>Cerebra</span>}
          </div>
        </td>
        <td className={styles.metricCell}>
          {info ? (
            info.status === "close" ? (
              <span className={styles.closedTag}>closed</span>
            ) : isUnparsed(info.unparsed, "storeSizeBytes") ? (
              <UnparsedValue />
            ) : (
              info.storeSize
            )
          ) : (
            "—"
          )}
        </td>
        <td className={styles.metricCellMuted}>
          {info ? `${info.primary}P/${info.replica}R` : "—"}
        </td>
        {nodes.map((node, nodeIdx) => {
          const key = cellKey(node.name, name);
          const cells = shardsByCell.get(key) ?? [];
          const isBoundary = lastStressedIdx >= 0 && nodeIdx === lastStressedIdx && nodeIdx < nodes.length - 1;
          return (
            <td key={node.name} className={`${styles.shardCell} ${isBoundary ? styles.stressDivider : ""}`}>
              <div
                className={styles.chipStack}
                data-node-name={node.name}
                data-index-name={name}
                ref={(el) => {
                  if (el) cellRefs.current.set(key, el);
                  else cellRefs.current.delete(key);
                }}
              >
                {cells.map((cell) => renderChip(cell))}
              </div>
            </td>
          );
        })}
        {hasUnassigned && (
          <td className={styles.shardCell}>
            <div className={styles.chipStack}>
              {(shardsByCell.get(cellKey(UNASSIGNED_ROW, name)) ?? []).map((cell) => renderChip(cell))}
            </div>
          </td>
        )}
      </tr>
    );
  }

  if (phone) {
    return (
      <IndexCardList
        indexNames={indexNames}
        indicesByName={indicesByName}
        shards={shards}
        activeIndex={activeIndex}
        onSelectIndex={onSelectIndex}
      />
    );
  }

  return (
    <div className={styles.scrollFrame}>
    <div className={styles.scrollWrap} ref={scrollRef}>
      <table
        ref={tableRef}
        className={`${styles.table} ${compactNodes ? styles.tableCompact : ""}`}
        style={everyColumnSet ? { width: 0 } : { minWidth: tableMinWidth }}
      >
        <colgroup>
          <col style={{ width: widths.index }} />
          <col style={{ width: widths.size }} />
          <col style={{ width: widths.shards }} />
          {nodes.map((node) => {
            const width = nodeWidth(node.name);
            return <col key={node.name} style={width === undefined ? undefined : { width }} />;
          })}
          {hasUnassigned && <col style={{ width: unassignedColumnWidth }} />}
        </colgroup>
        <thead>
          <tr>
            <th className={styles.indexHeader}>
              Index
              <ColumnResizer column="index" label="Index" min={COLUMN_LIMITS.index[0]} max={COLUMN_LIMITS.index[1]} width={widths.index} onCommit={commit} />
            </th>
            <th className={styles.metricHeader}>
              Size
              <ColumnResizer column="size" label="Size" min={COLUMN_LIMITS.size[0]} max={COLUMN_LIMITS.size[1]} width={widths.size} onCommit={commit} />
            </th>
            <th className={styles.metricHeader}>
              Shards
              <ColumnResizer column="shards" label="Shards" min={COLUMN_LIMITS.shards[0]} max={COLUMN_LIMITS.shards[1]} width={widths.shards} onCommit={commit} />
            </th>
            {nodes.map((node, nodeIdx) => {
              const metrics = getNodeMetrics(node, health);
              const diskPct = Math.min(100, Math.max(0, node.diskUsedPercent));
              const wmLow = Math.min(98, Math.max(2, health.diskWatermarkLowPercent || 75));
              const stress = highlightStressed ? stressByNode.get(node.name) : undefined;
              const stressHeaderClass =
                stress?.level === "danger"
                  ? styles.nodeHeaderDanger
                  : stress?.level === "warn"
                    ? styles.nodeHeaderWarn
                    : "";
              const isBoundary = lastStressedIdx >= 0 && nodeIdx === lastStressedIdx && nodeIdx < nodes.length - 1;
              const fullTooltip = `${node.name}\n${node.shards} shards · disk ${metrics.disk.label} (${node.diskAvail} free / ${node.diskTotal})\nheap ${metrics.heap.label} · cpu ${metrics.cpu.label} · load ${metrics.load.label}`;
              return (
                <th
                  key={node.name}
                  className={`${styles.nodeHeader} ${stressHeaderClass} ${isBoundary ? styles.stressDivider : ""}`}
                  data-e2e="node-header"
                  data-node={node.name}
                >
                  <div
                    className={styles.nodeHeaderTop}
                    data-tooltip={compactNodes ? fullTooltip : undefined}
                    data-tooltip-pos="below"
                  >
                    <span className={styles.nodeTitle}>
                      <TruncatedName name={node.name} tooltip={compactNodes ? false : undefined} />
                    </span>
                  </div>
                  <div
                    className={styles.diskTrack}
                    data-tooltip={
                      compactNodes
                        ? fullTooltip
                        : `disk: ${Math.round(diskPct)}% used (${node.diskAvail} free / ${node.diskTotal}) · watermark ${wmLow}%`
                    }
                    data-tooltip-pos="below"
                  >
                    <div
                      className={barFillClass(diskPct, health.diskWatermarkLowPercent, health.diskWatermarkHighPercent)}
                      style={{ width: `${diskPct}%` }}
                    />
                    <span className={styles.watermarkTick} style={{ left: `${wmLow}%` }} aria-hidden="true" />
                  </div>
                  {stress?.reason && (
                    <span
                      data-e2e="stress-badge"
                      className={
                        stress.level === "danger" ? styles.stressTagDanger : styles.stressTagWarn
                      }
                    >
                      {stress.reason}
                    </span>
                  )}
                  <div className={styles.nodeMetrics} data-e2e="node-metrics">
                    {/* Pairs read down the columns: heap over disk, cpu over load. */}
                    <div className={styles.nodeMetricsRow}>
                      <NodeMetricText label="heap" metric={metrics.heap} />
                      <NodeMetricText label="cpu" metric={metrics.cpu} />
                    </div>
                    <div className={styles.nodeMetricsRow}>
                      <NodeMetricText label="disk" metric={metrics.disk} />
                      <NodeMetricText label="load" metric={metrics.load}>
                        {metrics.waiting && (
                          <span className={styles.waitingSlot}>
                            <WaitingMarker />
                          </span>
                        )}
                      </NodeMetricText>
                    </div>
                  </div>
                  <ColumnResizer
                    column={nodeColumnKey(node.name)}
                    label={node.name}
                    min={COLUMN_LIMITS.node[0]}
                    max={COLUMN_LIMITS.node[1]}
                    width={nodeWidth(node.name)}
                    onCommit={commit}
                  />
                </th>
              );
            })}
            {hasUnassigned && (
              <th className={styles.unassignedHeader}>
                Unassigned
                <ColumnResizer
                  column="unassigned"
                  label="Unassigned"
                  min={COLUMN_LIMITS.unassigned[0]}
                  max={COLUMN_LIMITS.unassigned[1]}
                  width={unassignedColumnWidth}
                  onCommit={commit}
                />
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {entries.length === 0 && (
            <tr>
              <td className={styles.emptyCell} colSpan={3 + nodes.length + (hasUnassigned ? 1 : 0)}>
                No indices match the current filters.
              </td>
            </tr>
          )}
          {entries.map((entry) => {
            if (entry.kind === "index") return renderIndexRow(entry.name);
            const { group } = entry;
            const expanded = expandedGroups.has(group.prefix);
            return (
              <Fragment key={`group:${group.prefix}`}>
                <tr className={styles.groupRow}>
                  <td className={styles.indexCell}>
                    <button
                      type="button"
                      className={styles.groupToggle}
                      aria-expanded={expanded}
                      onClick={() => toggleGroup(group.prefix)}
                    >
                      <span className={styles.groupCaret}>{expanded ? "▾" : "▸"}</span>
                      <span
                        className={`${styles.healthDot} ${
                          group.worstHealth === "red"
                            ? styles.healthRed
                            : group.worstHealth === "yellow"
                              ? styles.healthYellow
                              : styles.healthGreen
                        }`}
                        aria-hidden="true"
                      />
                      <span className={styles.groupName} data-index-label={group.prefix} data-tooltip={group.prefix}>
                        {group.prefix}
                      </span>
                      <span className={styles.groupCount}>{group.indices.length}</span>
                    </button>
                  </td>
                  <td className={styles.metricCell}>{formatBytesShort(group.totalBytes)}</td>
                  <td className={styles.metricCellMuted}>—</td>
                  <td
                    className={styles.groupSummaryCell}
                    colSpan={nodes.length + (hasUnassigned ? 1 : 0)}
                    onClick={() => toggleGroup(group.prefix)}
                  >
                    <span className={styles.groupSummary}>
                      <span
                        className={group.backedUpCount === group.indices.length ? styles.groupBackupAll : styles.groupBackup}
                        data-e2e="group-backup"
                      >
                        <span className={styles.groupBackupLabel}>Backed up</span> {group.backedUpCount}/{group.indices.length}
                      </span>
                      <span>{expanded ? "Click to collapse" : "Click to expand"}</span>
                    </span>
                  </td>
                </tr>
                {expanded && group.indices.map((name) => renderIndexRow(name, true))}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
      {moreRight && <div className={styles.edgeFade} aria-hidden="true" />}
    </div>
  );
}
