// Snapshot repositories, the snapshot lists, running snapshots and restored indices.
import type { ActiveSnapshot, IndexSummary, RestoredIndex, SnapshotInfo, SnapshotRepository } from "../../src/api/types";
import type { ScenarioConfig } from "./types";
import { DAY, GB, NOW_MS, dateParts, fnv, pad } from "./util";

export interface SnapshotData {
  repositories: SnapshotRepository[];
  snapshots: Record<string, SnapshotInfo[]>;
  activeSnapshots: ActiveSnapshot[];
  restoredIndices: RestoredIndex[];
  activeRestores: string[];
}

export function buildSnapshotData(cfg: ScenarioConfig, indices: IndexSummary[]): SnapshotData {
  const coveredNames = indices.filter((i) => i.hasSnapshot).map((i) => i.name);
  const snapshots: Record<string, SnapshotInfo[]> = {};
  const repositories: SnapshotRepository[] = [];
  const activeSnapshots: ActiveSnapshot[] = [];
  for (const repo of cfg.repos) {
    repositories.push({
      name: repo.name,
      type: "s3",
      settings: { bucket: `${repo.bucket}`, base_path: "snapshots", client: "default", max_snapshot_bytes_per_sec: "200mb" },
    });
    const list: SnapshotInfo[] = [];
    for (let k = 0; k < repo.count; k += 1) {
      const startMs = NOW_MS - k * DAY - 9 * 3_600_000 + fnv(`${repo.name}${k}`) % 600_000;
      const { y, m, d } = dateParts(startMs);
      const stamp = `${y}.${m}.${d}`;
      let state = "SUCCESS";
      if (k === 0 && repo.inProgress > 0) state = "IN_PROGRESS";
      else if (k === 1 && repo.inProgress > 1) state = "IN_PROGRESS";
      else if (k >= 3 && k < 3 + repo.failed) state = "FAILED";
      else if (k >= 7 && k < 7 + repo.partial) state = "PARTIAL";
      const idx = k === 0 ? coveredNames : coveredNames.filter((n) => fnv(`${n}${repo.name}${k}`) % 10 < 8);
      const totalShards = Math.max(1, idx.length * 2);
      const failedShards = state === "PARTIAL" ? 3 : state === "FAILED" ? totalShards : 0;
      const duration = 240_000 + (fnv(`${repo.name}${k}d`) % 3_000_000);
      const inProgress = state === "IN_PROGRESS";
      const name = `${repo.name === "s3-archive" ? "archive" : "daily"}-snapshot-${stamp}-0300`;
      list.push({
        name,
        uuid: `u${pad(k, 3)}${fnv(name).toString(16)}`,
        state,
        indices: idx,
        startTime: new Date(startMs).toISOString(),
        endTime: inProgress ? undefined : new Date(startMs + duration).toISOString(),
        durationMillis: inProgress ? 0 : duration,
        shardsTotal: totalShards,
        shardsSuccessful: inProgress ? Math.floor(totalShards * 0.4) : totalShards - failedShards,
        shardsFailed: failedShards,
        failures: failedShards > 0 ? [{ index: idx[0] ?? "n/a", shard_id: 0, reason: "IndexShardSnapshotFailedException[repository unreachable]" }] : undefined,
        includeGlobalState: false,
        version: "7.17.0",
        totalBytes: state === "SUCCESS" ? Math.round((8 + (fnv(name) % 400) / 10) * GB) : undefined,
      });
      if (inProgress) {
        const total = Math.round(180 * GB);
        activeSnapshots.push({
          name,
          uuid: list[list.length - 1].uuid,
          repository: repo.name,
          state: "STARTED",
          shardsTotal: totalShards,
          shardsDone: Math.floor(totalShards * 0.4),
          shardsFailed: 0,
          bytesTotal: total,
          bytesDone: Math.round(total * (k === 0 ? 0.42 : 0.17)),
          startTimeMs: startMs,
          elapsedMillis: NOW_MS - startMs,
        });
      }
    }
    snapshots[repo.name] = list;
  }

  const restoredIndices: RestoredIndex[] = indices
    .filter((i) => i.name.startsWith("restored-"))
    .map((i) => ({ index: i.name, alias: "cerebra-restored-2026-11-10", restoredAt: new Date(NOW_MS - 9 * DAY).toISOString() }));

  // Restored indices first (L has some), then a restored copy of a covered index.
  const restoring = cfg.restoring ?? 0;
  const activeRestores = [...restoredIndices.map((r) => r.index), ...coveredNames.map((n) => `restored-${n}`)].slice(0, restoring);

  return { repositories, snapshots, activeSnapshots, restoredIndices, activeRestores };
}
