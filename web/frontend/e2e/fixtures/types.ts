// Shapes shared by the fixture modules.
import type {
  ActiveSnapshot,
  ComponentTemplateDetail,
  ComponentTemplateSummary,
  IndexTemplateDetail,
  IndexTemplateSummary,
  Me,
  NodeMemoryStat,
  Overview,
  RestoredIndex,
  SnapshotInfo,
  SnapshotRepository,
  ThreadPoolStat,
  UnassignedPrimaryShard,
} from "../../src/api/types";

export type ScenarioId = "S" | "M" | "L";

export interface Scenario {
  id: ScenarioId;
  host: string;
  me: Me;
  overview: Overview;
  repositories: SnapshotRepository[];
  snapshots: Record<string, SnapshotInfo[]>;
  activeSnapshots: ActiveSnapshot[];
  restoredIndices: RestoredIndex[];
  /** Indices an in-progress restore is recovering; empty = no restore banner. */
  activeRestores: string[];
  unassignedPrimaries: UnassignedPrimaryShard[];
  failedAllocations: UnassignedPrimaryShard[];
  clusterSettings: { persistent: Record<string, string>; transient: Record<string, string>; defaults: Record<string, string> };
  threadPools: ThreadPoolStat[];
  memoryStats: NodeMemoryStat[];
  /** Each entry answers both the list row (its own summary fields) and
   *  GET /index-templates/<name> (its "template" body) from one fixture. */
  indexTemplates: (IndexTemplateSummary & { template: IndexTemplateDetail })[];
  /** Same one-fixture-answers-both-endpoints shape as indexTemplates. */
  componentTemplates: (ComponentTemplateSummary & { template: ComponentTemplateDetail })[];
}

export interface IndexSpec {
  name: string;
  system: boolean;
  createdMs: number;
  primaries: number;
  replicas: number;
  shardBytes: number;
}

export interface Series {
  prefix: string;
  kind: "daily" | "rollover";
  count: number;
  primaries: number;
  replicas: number;
  shardGb: number;
  sep?: "." | "-";
  firstSeq?: number;
}

export interface NodeOpts {
  count: number;
  diskTotalBytes: number;
  /** index (0-based) -> overrides */
  hot: Record<number, { disk?: number; heap?: number; cpu?: number }>;
  warm?: Record<number, { disk?: number; heap?: number; cpu?: number }>;
  masters: number;
  /** index (0-based) -> a node with high load at low CPU (threads waiting, not computing); loadPerCore 1.2 = 120% of its cores */
  loadHot?: Record<number, { cpu: number; loadPerCore: number }>;
}

export interface ScenarioConfig {
  id: ScenarioId;
  host: string;
  clusterName: string;
  seed: number;
  nodes: NodeOpts;
  series: Series[];
  withSystem: boolean;
  /** how many of the largest/other indices get which problem; all zero for a green cluster */
  red: number;
  yellow: number;
  initializing: number;
  relocating: number;
  closed: number;
  aliased: number;
  coverage: number; // 0..1 share of indices that some snapshot holds
  repos: { name: string; bucket: string; count: number; inProgress: number; failed: number; partial: number }[];
  restored: number;
  /** Indices of a restore still recovering when the page loads (a banner with Cancel restore); 0 = none. */
  restoring?: number;
}
