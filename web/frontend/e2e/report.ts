import type { Issue } from "./checks";
import type { ScenarioId } from "./fixtures/generator";

export interface RenderRecord {
  scenario: ScenarioId;
  page: string;
  state: string;
  viewport: { width: number; height: number };
  theme: "dark" | "light";
  /** Relative to e2e/out; null when the state was unreachable. */
  screenshot: string | null;
  unmockedCalls: string[];
  /** At most MAX_ISSUES_PER_TYPE per type; the rest is counted in truncatedCount, see capIssues. */
  issues: Issue[];
  /** Exact number of issues per type before capping; the summary counts from it. */
  issueCounts?: Record<string, number>;
  /** Issues dropped by the cap. */
  truncatedCount?: number;
  /** Distinct keys (type|selector|text with digits collapsed) that only dropped issues carry. */
  droppedKeys?: string[];
  /** Why the state could not be reached; absent for a normal render. */
  unreachable?: string;
  durationMs: number;
}

const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
// Row-to-row noise (dates, counts, sizes) must not split one problem into dozens.
const norm = (s: string) => s.replace(/\d+/g, "#");

/** Issues kept per type in one render; touch-target alone reports thousands on a phone. */
export const MAX_ISSUES_PER_TYPE = 50;

export const issueKey = (i: Issue) => `${i.type}|${i.selector}|${norm(i.text)}`;

/** Keeps the first `limit` issues per type; counts stay exact through issueCounts and droppedKeys. */
export function capIssues(all: Issue[], limit = MAX_ISSUES_PER_TYPE): Pick<RenderRecord, "issues" | "issueCounts" | "truncatedCount" | "droppedKeys"> {
  const issueCounts: Record<string, number> = {};
  const kept: Issue[] = [];
  const dropped: Issue[] = [];
  for (const i of all) {
    issueCounts[i.type] = (issueCounts[i.type] ?? 0) + 1;
    (issueCounts[i.type] <= limit ? kept : dropped).push(i);
  }
  const keptKeys = new Set(kept.map(issueKey));
  const droppedKeys = [...new Set(dropped.map(issueKey))].filter((k) => !keptKeys.has(k));
  return { issues: kept, issueCounts, truncatedCount: dropped.length, ...(droppedKeys.length > 0 ? { droppedKeys } : {}) };
}

export function renderKey(r: RenderRecord): string {
  return `${r.scenario}/${r.page}-${r.state}/${r.viewport.width}x${r.viewport.height}-${r.theme}`;
}

export function buildSummary(records: RenderRecord[], elapsedMs: number): string {
  const lines: string[] = [];
  const reached = records.filter((r) => !r.unreachable);
  const pngs = reached.filter((r) => r.screenshot).length;
  lines.push("# cerebra UI render report", "");
  lines.push(`- renders: ${records.length} (${pngs} PNG, ${records.length - reached.length} unreachable)`);
  lines.push(`- wall time: ${(elapsedMs / 1000).toFixed(0)}s`);
  const unmocked = new Map<string, number>();
  for (const r of records) for (const c of r.unmockedCalls) unmocked.set(c, (unmocked.get(c) ?? 0) + 1);
  lines.push(`- unmocked API calls: ${unmocked.size === 0 ? "none" : unmocked.size}`);
  lines.push("");

  // ---- counts per issue type
  const types = new Map<string, { total: number; renders: Set<string>; distinct: Set<string> }>();
  const typeOf = (type: string) => {
    let t = types.get(type);
    if (!t) types.set(type, (t = { total: 0, renders: new Set(), distinct: new Set() }));
    return t;
  };
  for (const r of records) {
    for (const i of r.issues) {
      const t = typeOf(i.type);
      t.renders.add(renderKey(r));
      t.distinct.add(issueKey(i));
    }
    for (const [type, n] of Object.entries(r.issueCounts ?? {})) typeOf(type).total += n;
    for (const k of r.droppedKeys ?? []) {
      const t = typeOf(k.split("|", 1)[0]);
      t.renders.add(renderKey(r));
      t.distinct.add(k);
    }
    // A record from an older run has no counts: its stored issues are all there is.
    if (!r.issueCounts) for (const i of r.issues) typeOf(i.type).total += 1;
  }
  lines.push("## Issues by type", "", "| type | occurrences | distinct | renders affected |", "|---|---:|---:|---:|");
  for (const [type, t] of [...types].sort((a, b) => b[1].total - a[1].total)) {
    lines.push(`| ${type} | ${t.total} | ${t.distinct.size} | ${t.renders.size} |`);
  }
  if (types.size === 0) lines.push("| (none) | 0 | 0 | 0 |");
  lines.push("");

  // ---- top distinct issues
  interface Agg {
    type: string;
    selector: string;
    text: string;
    renders: Set<string>;
    example: string | null;
    detail: string;
    fulltext?: boolean;
  }
  const agg = new Map<string, Agg>();
  for (const r of records) {
    for (const i of r.issues) {
      const key = `${i.type}|${i.selector}|${norm(i.text)}`;
      const a = agg.get(key) ?? { type: i.type, selector: i.selector, text: i.text, renders: new Set(), example: null, detail: i.detail, fulltext: i.fulltext };
      a.renders.add(renderKey(r));
      if (!a.example && r.screenshot) a.example = r.screenshot;
      agg.set(key, a);
    }
  }
  const top = [...agg.values()].sort((a, b) => b.renders.size - a.renders.size || a.type.localeCompare(b.type) || a.selector.localeCompare(b.selector)).slice(0, 30);
  lines.push(
    "## Top 30 distinct issues",
    "",
    `Distinct = type + selector + text, with digit runs collapsed to # so per-row values do not split one problem (report.json keeps the raw text). ${agg.size} distinct in total. Lists below read the stored issues, at most ${MAX_ISSUES_PER_TYPE} per type per render; the counts above are exact.`,
    "",
    "| # | type | selector | text | renders | example screenshot (under e2e/out/) | detail |",
    "|---:|---|---|---|---:|---|---|",
  );
  top.forEach((a, n) => {
    const note = a.fulltext === undefined ? a.detail : `${a.detail}; fulltext=${a.fulltext}`;
    lines.push(`| ${n + 1} | ${a.type} | \`${esc(a.selector)}\` | ${esc(a.text.slice(0, 60))} | ${a.renders.size} | ${a.example ?? "-"} | ${esc(note.slice(0, 140))} |`);
  });
  if (top.length === 0) lines.push("| - | no issues | | | | | |");
  lines.push("");

  // ---- same problem across different texts (option labels, index names, dates)
  const bySel = new Map<string, { type: string; selector: string; texts: Set<string>; renders: Set<string> }>();
  for (const r of records) {
    for (const i of r.issues) {
      const k = `${i.type}|${i.selector}`;
      const a = bySel.get(k) ?? { type: i.type, selector: i.selector, texts: new Set(), renders: new Set() };
      a.texts.add(norm(i.text));
      a.renders.add(renderKey(r));
      bySel.set(k, a);
    }
  }
  lines.push("## Top 15 by type + selector (texts merged)", "", "| type | selector | distinct texts | renders |", "|---|---|---:|---:|");
  for (const a of [...bySel.values()].sort((x, y) => y.renders.size - x.renders.size || y.texts.size - x.texts.size).slice(0, 15)) {
    lines.push(`| ${a.type} | \`${esc(a.selector)}\` | ${a.texts.size} | ${a.renders.size} |`);
  }
  if (bySel.size === 0) lines.push("| (none) | | 0 | 0 |");
  lines.push("");

  // ---- unreachable
  const unreachable = new Map<string, { reasons: Set<string>; n: number }>();
  for (const r of records.filter((x) => x.unreachable)) {
    const k = `${r.scenario} ${r.page}-${r.state}`;
    const u = unreachable.get(k) ?? { reasons: new Set(), n: 0 };
    u.n += 1;
    u.reasons.add(r.unreachable ?? "");
    unreachable.set(k, u);
  }
  lines.push("## Unreachable states", "");
  if (unreachable.size === 0) lines.push("None.");
  else for (const [k, u] of unreachable) lines.push(`- ${k}: ${u.n} renders - ${[...u.reasons].join(" // ")}`);
  lines.push("");

  lines.push("## Unmocked API calls", "");
  if (unmocked.size === 0) lines.push("None.");
  else for (const [c, n] of unmocked) lines.push(`- ${c} (${n} renders)`);
  lines.push("");
  return lines.join("\n");
}
