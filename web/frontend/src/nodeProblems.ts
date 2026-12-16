import type { NodeMetrics, MetricLevel } from "./nodeMetrics";

const METRICS = ["heap", "disk", "cpu", "load"] as const;
export type ProblemMetric = (typeof METRICS)[number];

const RANK: Record<MetricLevel, number> = { ok: 0, warn: 1, danger: 2 };

export interface NodeProblems {
  /** The worst level across heap, disk, CPU and load. */
  level: MetricLevel;
  /** Metrics at warn or danger, in heap, disk, CPU, load order. */
  metrics: ProblemMetric[];
  /** Sort key: level rank, then percentage points past the threshold of that level. Higher is worse. */
  score: [number, number];
}

/**
 * How a node ranks for "Problems first": its worst metric relative to the
 * thresholds it was judged against. Danger before warn, then by how far the
 * value is past that level's threshold. Nodes with nothing wrong rank by how
 * close their worst metric is to warn (negative distance).
 */
export function getNodeProblems(metrics: NodeMetrics): NodeProblems {
  let score: [number, number] = [0, -1e9];
  const flagged: ProblemMetric[] = [];
  let level: MetricLevel = "ok";
  for (const key of METRICS) {
    const m = metrics[key];
    if (!Number.isFinite(m.percent)) continue;
    const threshold = m.level === "danger" ? m.danger : m.warn;
    const candidate: [number, number] = [RANK[m.level], m.percent - threshold];
    if (candidate[0] > score[0] || (candidate[0] === score[0] && candidate[1] > score[1])) score = candidate;
    if (m.level !== "ok") flagged.push(key);
    if (RANK[m.level] > RANK[level]) level = m.level;
  }
  return { level, metrics: flagged, score };
}

/** Descending comparator: the worst node first. */
export function compareProblems(a: NodeProblems, b: NodeProblems): number {
  return b.score[0] - a.score[0] || b.score[1] - a.score[1];
}
