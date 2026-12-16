import type { ClusterHealth, NodeSummary } from "./api/types";
import { getNodeMetrics } from "./nodeMetrics";

/**
 * Extracts a logical series prefix from time-series or rollover index names
 * (e.g. "filebeat-2026.12.02" -> "filebeat-*", "logs-000042" -> "logs-*").
 * Returns null for names without a recognizable trailing suffix.
 */
export function extractIndexPrefix(name: string): string | null {
  const match = /^(.+?)[-_](?:\d{4}[._-]?\d{2}(?:[._-]?\d{2})?|\d{6,})$/.exec(name);
  return match ? `${match[1]}-*` : null;
}

export interface NodeStress {
  level: "ok" | "warn" | "danger";
  score: number;
  /** Short worst-metric badge shown when Hot nodes mode is active (e.g. "DISK 87%", "LOAD 120%"). */
  reason?: string;
}

/** Classifies how overloaded a node is against the cluster's disk/heap/CPU/load thresholds. */
export function getNodeStress(node: NodeSummary, health: ClusterHealth): NodeStress {
  const m = getNodeMetrics(node, health);
  const checks = [
    { label: "DISK", metric: m.disk },
    { label: "HEAP", metric: m.heap },
    { label: "CPU", metric: m.cpu },
    { label: "LOAD", metric: m.load },
  ];

  let level: "ok" | "warn" | "danger" = "ok";
  let worstScore = 0;
  let worstLabel = "";
  let worstPercent = 0;

  for (const { label, metric } of checks) {
    if (!Number.isFinite(metric.percent)) continue;
    const tier = metric.level === "danger" ? 2 : metric.level === "warn" ? 1 : 0;
    if (tier === 2) level = "danger";
    else if (tier === 1 && level === "ok") level = "warn";
    const metricScore = tier * 1000 + (metric.percent / Math.max(1, metric.warn)) * 100;
    if (metricScore > worstScore) {
      worstScore = metricScore;
      worstLabel = label;
      worstPercent = metric.percent;
    }
  }

  return {
    level,
    score: worstScore,
    reason: level === "ok" ? undefined : `${worstLabel} ${Math.round(worstPercent)}%`,
  };
}
