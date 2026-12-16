import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { api, ApiRequestError } from "../api/client";
import type { ClusterHealth, NodeMemoryStat, NodeSummary, ThreadPoolStat } from "../api/types";
import { compareNames } from "../format";
import { useFrozenColumns } from "../hooks/useFrozenColumns";
import { useMe } from "../hooks/useMeContext";
import { useViewportClass } from "../styles/breakpoints";
import { ColumnResizer } from "./ColumnResizer";
import { SortableHeader as SharedSortableHeader } from "./SortableHeader";
import { ConfirmDialog } from "./ConfirmDialog";
import { Modal } from "./Modal";
import { NodeThreadPools } from "./NodeThreadPools";
import { TruncatedName } from "./TruncatedName";
import { getNodeMetrics, type MetricLevel, type NodeMetric, type NodeMetrics } from "../nodeMetrics";
import { compareProblems, getNodeProblems, type NodeProblems } from "../nodeProblems";
import { isUnparsed } from "../unparsed";
import { RefreshIcon } from "./RefreshIcon";
import { UnparsedValue } from "./UnparsedValue";
import { WaitingMarker } from "./WaitingMarker";
import styles from "./NodesTable.module.css";

interface Props {
  host: string;
  nodes: NodeSummary[];
  health: ClusterHealth;
  excludedNodes: string[];
  exclusionsUnavailable: boolean;
  onSetExcluded: (name: string, exclude: boolean) => void;
  onClearExcludes: () => void;
}

// 0 is "off", the way Grafana's refresh picker does it: one control for both
// whether to poll and how often, instead of a toggle beside an interval.
const POLL_PRESETS = [
  { label: "Off", ms: 0 },
  { label: "5s", ms: 5_000 },
  { label: "10s", ms: 10_000 },
  { label: "15s", ms: 15_000 },
  { label: "30s", ms: 30_000 },
  { label: "1m", ms: 60_000 },
];

// Map single-letter node roles to full names; unknown letters fall back unchanged.
// _cat/nodes documents only a few, but emits more in practice (e.g. "dimr").
const ROLE_LABELS: Record<string, string> = {
  d: "Data node",
  m: "Master-eligible node",
  i: "Ingest node",
  r: "Remote cluster client",
  l: "Machine learning node",
  t: "Transform node",
  v: "Voting-only master-eligible node",
  w: "Warm data node",
  c: "Cold data node",
  f: "Frozen data node",
  h: "Hot data node",
  s: "Content data node",
  o: "Search node",
  "-": "Coordinating node only",
};

// Column ids for dragged widths; Uptime and Version hide below desktop width.
type NodeColumn = "name" | "load" | "cpu" | "heap" | "disk" | "uptime" | "shards" | "version";
const ALL_COLUMNS: readonly NodeColumn[] = ["name", "load", "cpu", "heap", "disk", "uptime", "shards", "version"];
const PRIMARY_COLUMNS: readonly NodeColumn[] = ["name", "load", "cpu", "heap", "disk", "shards"];
const COLUMNS_KEY = "cerebra.nodesTable.columns.v1";
const COLUMN_LIMITS: Record<NodeColumn, readonly [number, number]> = {
  name: [120, 600],
  load: [72, 320],
  cpu: [64, 320],
  heap: [96, 700],
  disk: [96, 700],
  uptime: [64, 320],
  shards: [56, 240],
  version: [64, 320],
};

type SortKey = "problems" | "name" | "load1m" | "cpu" | "heapPercent" | "diskUsedPercent" | "uptime" | "shards";

/** The order select: the problems ordering first, then the same keys the column headers sort by. */
const ORDER_OPTIONS: { key: SortKey; label: string }[] = [
  { key: "problems", label: "Problems first" },
  { key: "name", label: "Name" },
  { key: "load1m", label: "Load per core" },
  { key: "cpu", label: "CPU" },
  { key: "heapPercent", label: "Heap" },
  { key: "diskUsedPercent", label: "Disk" },
  { key: "uptime", label: "Uptime" },
  { key: "shards", label: "Shards" },
];

/** A name reads best A to Z; everything else is looked at for its biggest value first. */
function defaultAscending(key: SortKey): boolean {
  return key === "name";
}

// ES sends uptime as formatted strings ("30.8m", "3.1d"), so parse to seconds for sorting.
const UPTIME_UNIT_SECONDS: Record<string, number> = {
  ms: 0.001,
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
};

function uptimeSeconds(uptime: string): number {
  const match = /^([\d.]+)(ms|[smhd])$/.exec(uptime.trim());
  if (!match) return 0;
  return Number.parseFloat(match[1]) * (UPTIME_UNIT_SECONDS[match[2]] ?? 0);
}

// Sort by judged value (load per core, not raw average); unknown metrics sort to bottom.
function metricPercent(metric: NodeMetric): number {
  return Number.isFinite(metric.percent) ? metric.percent : -1;
}

function sortValue(row: Row, key: Exclude<SortKey, "problems">): number | string {
  switch (key) {
    case "name":
      return row.node.name;
    case "uptime":
      return uptimeSeconds(row.node.uptime);
    case "load1m":
      return metricPercent(row.metrics.load);
    case "cpu":
      return metricPercent(row.metrics.cpu);
    case "heapPercent":
      return metricPercent(row.metrics.heap);
    case "diskUsedPercent":
      return metricPercent(row.metrics.disk);
    case "shards":
      return row.node.shards;
  }
}

interface Row {
  node: NodeSummary;
  metrics: NodeMetrics;
  problems: NodeProblems;
}

function roleLabel(role: string) {
  return ROLE_LABELS[role] ?? role;
}

function fillClass(level: MetricLevel) {
  if (level === "danger") return styles.meterFillDanger;
  if (level === "warn") return styles.meterFillWarn;
  return styles.meterFill;
}

// Color both text and bar fill when at warn or danger level.
function textClass(level: MetricLevel) {
  if (level === "danger") return styles.textDanger;
  if (level === "warn") return styles.textWarn;
  return "";
}

function clampPercent(percent: number): number {
  return Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
}

function Meter({
  metric,
  detail,
  detailTail,
  unparsed,
}: {
  metric: NodeMetric;
  detail?: string;
  // Narrow columns drop this part ("/ 4.0tb"); it stays in the tooltip.
  detailTail?: string;
  // True if the backend couldn't parse the value.
  unparsed?: boolean;
}) {
  if (unparsed) {
    return (
      <div className={styles.meterCell}>
        <UnparsedValue />
      </div>
    );
  }
  return (
    <div className={styles.meterCell}>
      <div className={styles.meterReadout}>
        <span className={`${styles.meterPercent} ${textClass(metric.level)}`}>{Math.round(metric.percent)}%</span>
        {detail && (
          <span className={styles.meterDetail} data-nowrap="" data-tooltip={detailTail ? `${detail}${detailTail}` : undefined}>
            {detail}
            {detailTail && <span className={styles.meterDetailTail}>{detailTail}</span>}
          </span>
        )}
      </div>
      <div className={styles.meterTrack}>
        <div className={`${styles.meterFill} ${fillClass(metric.level)}`} style={{ width: `${clampPercent(metric.percent)}%` }} />
      </div>
    </div>
  );
}

// Phone cards show this bar instead of the full Meter widget.
function CellBar({ metric }: { metric: NodeMetric }) {
  return (
    <span className={styles.cellBar} aria-hidden="true">
      <span className={`${styles.cellBarFill} ${fillClass(metric.level)}`} style={{ width: `${clampPercent(metric.percent)}%` }} />
    </span>
  );
}

export function NodesTable({ host, nodes, health, excludedNodes, exclusionsUnavailable, onSetExcluded, onClearExcludes }: Props) {
  const { can } = useMe();
  const canAllocate = can("cluster:settings:write");
  // _cat/nodes returns unordered results; sort by name for consistency.
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [ascending, setAscending] = useState(true);

  // Only roles present in the cluster; sorted for stable checkbox order.
  const allRoles = useMemo(() => {
    const set = new Set<string>();
    for (const node of nodes) for (const r of node.roles) set.add(r);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [nodes]);

  // New roles default to shown; checked means visible.
  const [hiddenRoles, setHiddenRoles] = useState<Set<string>>(() => new Set());

  function toggleRole(role: string) {
    setHiddenRoles((prev) => {
      const next = new Set(prev);
      if (next.has(role)) next.delete(role);
      else next.add(role);
      return next;
    });
  }

  const filteredNodes = useMemo(
    () => (hiddenRoles.size === 0 ? nodes : nodes.filter((n) => n.roles.some((r) => !hiddenRoles.has(r)))),
    [nodes, hiddenRoles],
  );

  const viewport = useViewportClass();
  const columns = viewport === "desktop" || viewport === "wide" ? ALL_COLUMNS : PRIMARY_COLUMNS;
  const tableRef = useRef<HTMLTableElement>(null);
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const sizing = useFrozenColumns({
    storageKey: COLUMNS_KEY,
    columns,
    tableRef,
    areaRef: tableScrollRef,
    layoutKey: `${columns.join(",")}|${filteredNodes.map((n) => `${n.name} ${n.version}`).join(",")}`,
    enabled: viewport !== "phone",
  });
  const resizer = (column: NodeColumn, label: string): ReactNode => (
    <ColumnResizer
      column={column}
      label={label}
      min={COLUMN_LIMITS[column][0]}
      max={COLUMN_LIMITS[column][1]}
      width={sizing.widthOf(column)}
      onStart={sizing.onStart}
      onEnd={sizing.onEnd}
      onCommit={sizing.commit}
    />
  );

  // Open node id (one at a time, not a set); opened node's data loaded on demand.
  const [openNodeId, setOpenNodeId] = useState<string | null>(null);
  const openNode = useMemo(() => nodes.find((n) => n.id === openNodeId) ?? null, [nodes, openNodeId]);

  // One cluster-wide call each; neither endpoint supports per-node scope.
  // Fetched on open and on refresh; never while closed.
  const [pools, setPools] = useState<ThreadPoolStat[] | null>(null);
  const [poolsError, setPoolsError] = useState<string | null>(null);
  const [poolsLoading, setPoolsLoading] = useState(false);
  const [memory, setMemory] = useState<NodeMemoryStat[] | null>(null);
  const [memoryError, setMemoryError] = useState<string | null>(null);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [pollMs, setPollMs] = useState(POLL_PRESETS[0].ms);

  function loadExpandedData() {
    setPoolsLoading(true);
    setPoolsError(null);
    api
      .threadPools(host)
      .then(setPools)
      .catch((err) => setPoolsError(err instanceof ApiRequestError ? err.message : "Failed to load"))
      .finally(() => setPoolsLoading(false));

    setMemoryLoading(true);
    setMemoryError(null);
    api
      .memoryStats(host)
      .then(setMemory)
      .catch((err) => setMemoryError(err instanceof ApiRequestError ? err.message : "Failed to load"))
      .finally(() => setMemoryLoading(false));
  }

  function openNodeDetail(nodeId: string) {
    setOpenNodeId(nodeId);
    if (pools === null && !poolsLoading) loadExpandedData();
  }

  // Auto-refresh only runs while the modal is open and the toggle is on.
  const pollTick = useRef(loadExpandedData);
  useEffect(() => {
    pollTick.current = loadExpandedData;
  });
  useEffect(() => {
    if (pollMs === 0 || !openNodeId) return;
    const id = setInterval(() => pollTick.current(), pollMs);
    return () => clearInterval(id);
  }, [openNodeId, pollMs]);

  const sorted = useMemo(() => {
    const rows: Row[] = filteredNodes.map((node) => {
      const metrics = getNodeMetrics(node, health);
      return { node, metrics, problems: getNodeProblems(metrics) };
    });
    rows.sort((a, b) => {
      const byName = compareNames(a.node.name, b.node.name);
      if (sortKey === "problems") return compareProblems(a.problems, b.problems) || byName;
      const av = sortValue(a, sortKey);
      const bv = sortValue(b, sortKey);
      let cmp: number;
      if (typeof av === "string" && typeof bv === "string") {
        // Numeric collation so node-2 < node-10.
        cmp = compareNames(av, bv);
      } else {
        cmp = Number(av) - Number(bv);
      }
      // Ties break by name for stable, predictable order.
      return (ascending ? cmp : -cmp) || byName;
    });
    return rows;
  }, [filteredNodes, health, sortKey, ascending]);

  function chooseOrder(key: SortKey) {
    setSortKey(key);
    setAscending(defaultAscending(key));
  }

  function toggleSort(key: SortKey) {
    if (key === sortKey) {
      setAscending((prev) => !prev);
    } else {
      chooseOrder(key);
    }
  }

  // Excluding asks for confirmation; including back skips it.
  const [excludeCandidate, setExcludeCandidate] = useState<string | null>(null);

  function requestToggle(name: string, isExcluded: boolean) {
    if (isExcluded) onSetExcluded(name, false);
    else setExcludeCandidate(name);
  }

  return (
    <div className={styles.wrapper}>
      {excludedNodes.length > 0 && (
        <div className={styles.excludeBanner}>
          <span>
            Excluded from shard allocation, shards moving off:{" "}
            <strong>{excludedNodes.join(", ")}</strong>
          </span>
          <button
            type="button"
            className={styles.clearExcludesButton}
            onClick={onClearExcludes}
            disabled={!canAllocate || exclusionsUnavailable}
          >
            Include all back
          </button>
        </div>
      )}
      <div className={styles.toolbar}>
        {allRoles.length > 0 && (
          <div className={styles.roleFilterBar}>
            {allRoles.map((role) => {
              const on = !hiddenRoles.has(role);
              return (
                <button
                  key={role}
                  type="button"
                  className={`${styles.rolePill} ${on ? styles.rolePillActive : ""}`}
                  aria-pressed={on}
                  onClick={() => toggleRole(role)}
                >
                  {roleLabel(role)}
                </button>
              );
            })}
          </div>
        )}
        <div className={styles.orderGroup}>
          <label className={styles.orderLabel}>
            Order
            <select
              className={styles.orderSelect}
              data-e2e="nodes-order"
              value={sortKey}
              onChange={(e) => chooseOrder(e.target.value as SortKey)}
            >
              {ORDER_OPTIONS.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={styles.orderDirection}
            onClick={() => setAscending((prev) => !prev)}
            disabled={sortKey === "problems"}
            aria-label={ascending ? "Ascending, click to reverse" : "Descending, click to reverse"}
            data-tooltip={sortKey === "problems" ? "Worst first" : ascending ? "Ascending" : "Descending"}
          >
            {ascending ? "▲" : "▼"}
          </button>
        </div>
      </div>
      <div className={styles.tableScroll} ref={tableScrollRef}>
      <table
        key={sizing.tableKey}
        ref={tableRef}
        className={sizing.fixed ? `${styles.nodeTable} ${styles.sized}` : styles.nodeTable}
      >
        <colgroup>
          {columns.map((column) => {
            const width = sizing.widthOf(column);
            return <col key={column} style={width === undefined ? undefined : { width }} />;
          })}
        </colgroup>
        <thead>
          <tr>
            <SortableHeader label="Name" sortBy="name" sortKey={sortKey} ascending={ascending} onToggle={toggleSort}>
              {resizer("name", "Name")}
            </SortableHeader>
            <SortableHeader
              label="Load (1m)"
              sortBy="load1m"
              sortKey={sortKey}
              ascending={ascending}
              onToggle={toggleSort}
              numeric
              className={styles.numericColumn}
            >
              {resizer("load", "Load")}
            </SortableHeader>
            <SortableHeader
              label="CPU"
              sortBy="cpu"
              sortKey={sortKey}
              ascending={ascending}
              onToggle={toggleSort}
              numeric
              className={styles.numericColumn}
            >
              {resizer("cpu", "CPU")}
            </SortableHeader>
            <SortableHeader
              label="Heap"
              sortBy="heapPercent"
              sortKey={sortKey}
              ascending={ascending}
              onToggle={toggleSort}
              className={styles.meterColumn}
            >
              {resizer("heap", "Heap")}
            </SortableHeader>
            <SortableHeader
              label="Disk"
              sortBy="diskUsedPercent"
              sortKey={sortKey}
              ascending={ascending}
              onToggle={toggleSort}
              className={styles.meterColumn}
            >
              {resizer("disk", "Disk")}
            </SortableHeader>
            <SortableHeader
              label="Uptime"
              sortBy="uptime"
              sortKey={sortKey}
              ascending={ascending}
              onToggle={toggleSort}
              numeric
              className={styles.secondaryColumn}
            >
              {resizer("uptime", "Uptime")}
            </SortableHeader>
            <SortableHeader label="Shards" sortBy="shards" sortKey={sortKey} ascending={ascending} onToggle={toggleSort} numeric>
              {resizer("shards", "Shards")}
            </SortableHeader>
            <th className={styles.secondaryColumn}>
              Version
              {resizer("version", "Version")}
            </th>
          </tr>
        </thead>
        <tbody>
          {sorted.map(({ node, metrics, problems }) => {
            const isExcluded = excludedNodes.includes(node.name);
            const { load, cpu } = metrics;
            const loadKnown = !isUnparsed(node.unparsed, "load1m");
            const loadTooltip = [
              loadKnown && Number.isFinite(load.percent)
                ? `Load ${node.load1m.toFixed(2)} on ${node.cpuCores} cores: ${Math.round(load.percent)}% per core\n(warn ${load.warn}%, danger ${load.danger}%)`
                : null,
              node.allocatedCpus && node.cpuCores && node.allocatedCpus < node.cpuCores
                ? `${node.cpuCores} cores on the host, ES is capped to ${node.allocatedCpus} by the processors setting`
                : null,
            ]
              .filter(Boolean)
              .join("\n");
            return (
              <tr key={node.id}>
                <td>
                  {problems.level !== "ok" && (
                    <span
                      className={`${styles.overloadMark} ${problems.level === "danger" ? styles.overloadDanger : styles.overloadWarn}`}
                      data-e2e="overload-marker"
                      data-level={problems.level}
                      data-metrics={problems.metrics.join(",")}
                      aria-hidden="true"
                    />
                  )}
                  <div className={styles.nodeNameRow}>
                    <div className={styles.nodeIdent}>
                      {/* Tooltip adds action hint; TruncatedName leaves it to wrapper. */}
                      <span
                        className={styles.nodeNameWrap}
                        data-tooltip={`${node.name}\nThread pools & memory`}
                        data-tooltip-pos="below"
                        data-tooltip-align="start"
                      >
                        <button
                          type="button"
                          className={styles.nodeNameButton}
                          onClick={() => openNodeDetail(node.id)}
                        >
                          <TruncatedName name={node.name} tooltip={false} />
                        </button>
                      </span>
                      {node.master && <span className={styles.masterMark}>MASTER</span>}
                      {isExcluded && <span className={styles.excludedMark}>EXCLUDED</span>}
                    </div>
                    {/* Always last in the name row; one place to find it. */}
                    <button
                      type="button"
                      className={isExcluded ? styles.includeButton : styles.excludeButton}
                      data-e2e={isExcluded ? "node-include" : "node-exclude"}
                      onClick={() => requestToggle(node.name, isExcluded)}
                      disabled={!canAllocate || exclusionsUnavailable}
                      data-tooltip={
                        !canAllocate
                          ? "Requires the cluster:settings:write permission"
                          : exclusionsUnavailable
                            ? "Waiting for the current allocation exclusions"
                          : isExcluded
                            ? "Include node in shard allocation"
                            : "Move this node's shards away and stop allocating to it"
                      }
                      data-tooltip-align="end"
                    >
                      {isExcluded ? "Include back" : "Exclude"}
                    </button>
                  </div>
                  <div className={styles.nodeMeta}>
                    <span className={styles.nodeIp}>{node.ip}</span>
                    <div className={styles.roles}>
                      {node.roles.map((r) => (
                        <span key={r} className={styles.roleChip} data-tooltip={roleLabel(r)}>
                          {r}
                        </span>
                      ))}
                    </div>
                  </div>
                  {node.attributes && Object.keys(node.attributes).length > 0 && (
                    <details className={styles.attributesDetails}>
                      <summary>Attributes</summary>
                      <dl className={styles.attributesList}>
                        {Object.entries(node.attributes).map(([key, value]) => (
                          <div
                            key={key}
                            className={styles.attributeRow}
                            data-tooltip={`${key}: ${value}`}
                            data-tooltip-align="start"
                          >
                            <dt>{key}</dt>
                            <dd>{value}</dd>
                          </div>
                        ))}
                      </dl>
                    </details>
                  )}
                </td>
                <td
                  className={`${styles.numeric} ${styles.statCell}`}
                  data-label="Load"
                  data-tooltip={loadTooltip || undefined}
                >
                  {loadKnown ? (
                    <>
                      <span className={styles.statValue}>
                        <span className={textClass(load.level)}>{node.load1m.toFixed(1)}</span>
                        {!!node.cpuCores && <span className={styles.coreCount}>/{node.cpuCores}</span>}
                        {metrics.waiting && <WaitingMarker className={styles.waitingMark} />}
                      </span>
                      <CellBar metric={load} />
                    </>
                  ) : (
                    <UnparsedValue />
                  )}
                </td>
                <td className={`${styles.numeric} ${styles.statCell}`} data-label="CPU">
                  {isUnparsed(node.unparsed, "cpu") ? (
                    <UnparsedValue />
                  ) : (
                    <>
                      <span className={`${styles.statValue} ${textClass(cpu.level)}`}>{cpu.label}</span>
                      <CellBar metric={cpu} />
                    </>
                  )}
                </td>
                <td className={styles.meterColumn} data-label="Heap">
                  <Meter
                    metric={metrics.heap}
                    detail={node.heapUsed}
                    detailTail={` / ${node.heapMax}`}
                    unparsed={isUnparsed(node.unparsed, "heapPercent") || isUnparsed(node.unparsed, "heapUsedBytes")}
                  />
                </td>
                <td className={styles.meterColumn} data-label="Disk">
                  {/* _cat/nodes reports free space (used = total - available).
                      Thresholds match ES's disk watermarks for consistency. */}
                  <Meter
                    metric={metrics.disk}
                    detail={`${node.diskAvail} free`}
                    detailTail={` / ${node.diskTotal}`}
                    unparsed={isUnparsed(node.unparsed, "diskUsedPercent") || isUnparsed(node.unparsed, "diskAvailBytes")}
                  />
                </td>
                <td className={`${styles.numeric} ${styles.secondaryColumn}`} data-label="Uptime">
                  {node.uptime}
                </td>
                <td className={styles.numeric} data-label="Shards">
                  {node.shards}
                </td>
                <td className={styles.secondaryColumn} data-label="Version">
                  {node.version}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>

      {excludeCandidate && (
        <ConfirmDialog
          title="Exclude node from allocation"
          message={
            <>
              <strong>{excludeCandidate}</strong> will be excluded from shard allocation. Its shards will be moved away to
              the other nodes, which adds recovery traffic while they relocate. Use Include back to stop.
            </>
          }
          confirmLabel="Exclude node"
          danger
          onConfirm={() => {
            onSetExcluded(excludeCandidate, true);
            setExcludeCandidate(null);
          }}
          onCancel={() => setExcludeCandidate(null)}
        />
      )}

      {openNode && (
        <Modal
          title={`${openNode.name} — thread pools & memory`}
          onClose={() => setOpenNodeId(null)}
          // Fits the pool table at max width (names cap at 310px).
          width={880}
          variant="details"
          e2e="node-details"
        >
          <div className={styles.modalToolbar}>
            <span className={styles.modalFactLabel}>Auto-refresh</span>
            <select
              className={styles.pollSelect}
              value={pollMs}
              onChange={(e) => setPollMs(Number(e.target.value))}
              aria-label="Auto-refresh interval"
            >
              {POLL_PRESETS.map((p) => (
                <option key={p.ms} value={p.ms}>
                  {p.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={styles.refreshIconButton}
              onClick={loadExpandedData}
              disabled={poolsLoading || memoryLoading}
              aria-label="Refresh now"
              data-tooltip="Refresh now"
            >
              <RefreshIcon spinning={poolsLoading || memoryLoading} />
            </button>
          </div>
          <NodeThreadPools
            node={openNode}
            pools={pools}
            poolsError={poolsError}
            poolsLoading={poolsLoading}
            memory={memory}
            memoryError={memoryError}
            memoryLoading={memoryLoading}
          />
        </Modal>
      )}
    </div>
  );
}

const sortClasses = {
  numeric: styles.numeric,
  sortButton: styles.sortButton,
  sortArrow: styles.sortArrow,
  sortArrowActive: styles.sortArrowActive,
};

function SortableHeader(props: Omit<ComponentProps<typeof SharedSortableHeader<SortKey>>, "classes">) {
  return <SharedSortableHeader {...props} classes={sortClasses} />;
}
