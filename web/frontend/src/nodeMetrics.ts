import type { ClusterHealth, NodeSummary } from "./api/types";
import { isUnparsed } from "./unparsed";

export type MetricLevel = "ok" | "warn" | "danger";

export interface NodeMetric {
  /** The raw reading: a percent for disk, heap and CPU, the 1-minute load average for load. */
  value: number;
  /** What the level is judged on: `value` for disk, heap and CPU, load per core in percent for load. NaN when unknown. */
  percent: number;
  level: MetricLevel;
  /** The percent thresholds `level` was judged against, after defaults. */
  warn: number;
  danger: number;
  /** Short display text: "87%" for disk, heap and CPU, "9.6/8" (load / cores) for load, "—" when unknown. */
  label: string;
}

export interface NodeMetrics {
  disk: NodeMetric;
  heap: NodeMetric;
  cpu: NodeMetric;
  load: NodeMetric;
  /** Load at warn or above while CPU is below its warn level: threads are waiting, not computing. */
  waiting: boolean;
}

const UNKNOWN = "—";

function judge(percent: number, warn: number, danger: number): MetricLevel {
  if (!Number.isFinite(percent)) return "ok";
  if (percent >= danger) return "danger";
  if (percent >= warn) return "warn";
  return "ok";
}

function percentMetric(value: number, missing: boolean, warn: number, danger: number): NodeMetric {
  const percent = missing ? NaN : value;
  return {
    value,
    percent,
    level: judge(percent, warn, danger),
    warn,
    danger,
    label: Number.isFinite(percent) ? `${Math.round(percent)}%` : UNKNOWN,
  };
}

/**
 * Disk (by the cluster's own watermarks), heap, CPU and load of a node judged
 * against the overview's thresholds. The one place levels are decided: the
 * Nodes page, the Table and Matrix headers and getNodeStress read it.
 */
export function getNodeMetrics(node: NodeSummary, health: ClusterHealth): NodeMetrics {
  const disk = percentMetric(
    node.diskUsedPercent,
    isUnparsed(node.unparsed, "diskUsedPercent"),
    health.diskWatermarkLowPercent || 75,
    health.diskWatermarkHighPercent || 85,
  );
  const heap = percentMetric(
    node.heapPercent,
    isUnparsed(node.unparsed, "heapPercent"),
    health.heapWarnPercent || 75,
    health.heapDangerPercent || 85,
  );
  const cpu = percentMetric(
    node.cpu,
    isUnparsed(node.unparsed, "cpu"),
    health.cpuWarnPercent || 70,
    health.cpuDangerPercent || 85,
  );

  const loadKnown = !isUnparsed(node.unparsed, "load1m") && Number.isFinite(node.load1m) && !!node.cpuCores;
  const loadPercent = loadKnown ? (node.load1m / (node.cpuCores as number)) * 100 : NaN;
  const loadWarn = health.loadWarnPercent || 70;
  const loadDanger = health.loadDangerPercent || 100;
  const load: NodeMetric = {
    value: node.load1m,
    percent: loadPercent,
    level: judge(loadPercent, loadWarn, loadDanger),
    warn: loadWarn,
    danger: loadDanger,
    label: loadKnown ? `${node.load1m.toFixed(1)}/${node.cpuCores}` : UNKNOWN,
  };

  return {
    disk,
    heap,
    cpu,
    load,
    waiting: load.level !== "ok" && Number.isFinite(cpu.percent) && cpu.percent < cpu.warn,
  };
}
