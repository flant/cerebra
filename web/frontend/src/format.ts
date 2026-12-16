/**
 * Renders a snapshot-cache refresh timestamp. Go's zero time.Time ("hasn't
 * refreshed yet") marshals as year 1, not the Unix epoch, so the year is what
 * distinguishes it - getTime() === 0 would miss it.
 */
export function formatRefreshedAt(refreshedAt: string): string {
  const date = new Date(refreshedAt);
  if (Number.isNaN(date.getTime()) || date.getFullYear() <= 1) return "never";
  return date.toLocaleTimeString();
}

/** Milliseconds since refreshedAt, or null if it hasn't refreshed yet. */
export function msSinceRefresh(refreshedAt: string): number | null {
  const date = new Date(refreshedAt);
  if (Number.isNaN(date.getTime()) || date.getFullYear() <= 1) return null;
  return Date.now() - date.getTime();
}

export function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${bytes}b`;
  const units = ["kb", "mb", "gb", "tb"] as const;
  let value = bytes;
  let unitIndex = -1;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex++;
  }
  return `${value.toFixed(1)}${units[unitIndex]}`;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** `YYYY-MM-DD HH:mm:ss` in the browser's local time; unparsable input comes back as is. */
export function formatTimestamp(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** The same instant in UTC, for the tooltip; undefined when there is nothing to show. */
export function isoUtc(iso?: string): string | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

export type SnapshotTone = "success" | "warning" | "danger" | "running";

/** FAILED and anything unknown (INCOMPATIBLE) are danger: PARTIAL is amber, a run in flight is neutral. */
export function snapshotTone(state: string): SnapshotTone {
  switch (state) {
    case "SUCCESS":
      return "success";
    case "PARTIAL":
      return "warning";
    case "IN_PROGRESS":
      return "running";
    default:
      return "danger";
  }
}

/** "just now", "42 seconds ago", "2 minutes ago": how old a reading is. */
export function formatAge(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 10) return "just now";
  const unit = (n: number, name: string) => `${n} ${name}${n === 1 ? "" : "s"} ago`;
  if (sec < 60) return unit(sec, "second");
  const min = Math.floor(sec / 60);
  if (min < 60) return unit(min, "minute");
  const hours = Math.floor(min / 60);
  if (hours < 48) return unit(hours, "hour");
  return unit(Math.floor(hours / 24), "day");
}

/** Numeric collation, so node-2 sorts before node-10. */
export function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true });
}

/** Why Restore is unavailable for a snapshot, or undefined when it is offered. */
export function restoreBlockReason(
  snapshot: { state: string; indices: string[] },
  canWrite: boolean,
): string | undefined {
  if (!canWrite) return "Requires the snapshot:write permission";
  if (snapshot.state === "IN_PROGRESS") return "Snapshot is still running";
  if (snapshot.state === "FAILED") return "A failed snapshot cannot be restored";
  if (snapshot.indices.length === 0) return "Snapshot holds no indices";
  return undefined;
}

/** 26 148 355 812 -> "26.1b": a phone's stat tile is too narrow for the full figure, whose tail would be clipped. */
export function compactCount(n: number): string {
  const units: [number, string][] = [
    [1e9, "b"],
    [1e6, "m"],
    [1e3, "k"],
  ];
  for (const [size, suffix] of units) {
    if (n >= size) return `${(n / size).toFixed(n / size >= 100 ? 0 : 1).replace(/\.0$/, "")}${suffix}`;
  }
  return String(n);
}
