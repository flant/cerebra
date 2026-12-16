// Shared constants and deterministic helpers for the fixture modules.

/** Fixed "now" for the whole harness; the page clock is pinned to it too. */
export const NOW_MS = Date.UTC(2026, 10, 19, 12, 0, 0);
export const DAY = 86_400_000;
export const GB = 1024 ** 3;
export const MB = 1024 ** 2;

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function fnv(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export const pad = (n: number, w = 2) => String(n).padStart(w, "0");

export function dateParts(ms: number): { y: number; m: string; d: string } {
  const dt = new Date(ms);
  return { y: dt.getUTCFullYear(), m: pad(dt.getUTCMonth() + 1), d: pad(dt.getUTCDate()) };
}

/** ES-style human size, as `_cat/indices` prints it ("12.3gb"). */
export function humanSize(bytes: number): string {
  const units = ["b", "kb", "mb", "gb", "tb"];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u += 1;
  }
  return u === 0 ? `${Math.round(v)}b` : `${v.toFixed(1)}${units[u]}`;
}
