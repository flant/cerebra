import type { Page, Route } from "@playwright/test";
import type { HostInfo, Me } from "../../src/api/types";
import type { Scenario } from "./generator";
import { NOW_MS } from "./generator";
import { GB } from "./util";

type Handler = (m: RegExpMatchArray, url: URL, sc: Scenario, body?: unknown) => unknown;

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

const seg = "([^/]+)";

// Routes are relative to /api/<host>; everything is matched on method + path.
const GET: [RegExp, Handler][] = [
  [/^\/overview$/, (_m, _u, sc) => sc.overview],
  [new RegExp(`^/indices/${seg}/snapshot-coverage$`), (m, _u, sc) => {
    const index = decodeURIComponent(m[1]);
    const snapshots = Object.entries(sc.snapshots).flatMap(([repository, list]) =>
      list
        .filter((s) => s.state === "SUCCESS" && s.indices.includes(index))
        .map((s) => ({ repository, snapshot: s.name, state: s.state, startTime: s.startTime, endTime: s.endTime })),
    );
    return { index, snapshots };
  }],
  [new RegExp(`^/indices/${seg}/unassigned-primaries$`), (m, _u, sc) => ({
    revision: "index-plan",
    shards: sc.unassignedPrimaries.filter((s) => s.index === decodeURIComponent(m[1])).map(({ shard, unassignedReason }) => ({ shard, unassignedReason })),
  })],
  [/^\/cluster\/unassigned-primaries$/, (_m, _u, sc) => ({ revision: "cluster-plan", shards: sc.unassignedPrimaries })],
  [/^\/cluster\/failed-allocations$/, (_m, _u, sc) => ({ shards: sc.failedAllocations })],
  [/^\/cluster\/settings$/, (_m, u, sc) => {
    const { persistent, transient, defaults } = sc.clusterSettings;
    return u.searchParams.get("includeDefaults") === "true" ? { persistent, transient, defaults } : { persistent, transient };
  }],
  [new RegExp(`^/indices/${seg}/settings$`), (m, u) => {
    const settings = { "index.number_of_shards": "2", "index.number_of_replicas": "1", "index.refresh_interval": "5s", "index.codec": "best_compression" };
    const defaults = { "index.max_result_window": "10000", "index.translog.durability": "request" };
    return { [decodeURIComponent(m[1])]: u.searchParams.get("includeDefaults") === "true" ? { settings, defaults } : { settings } };
  }],
  [/^\/nodes\/thread-pools$/, (_m, _u, sc) => sc.threadPools],
  [/^\/nodes\/memory-stats$/, (_m, _u, sc) => sc.memoryStats],
  [new RegExp(`^/indices/${seg}/shards/(\\d+)$`), (m, _u, sc) => {
    const row = sc.overview.shards.find((s) => s.index === decodeURIComponent(m[1]) && s.shard === Number(m[2]));
    return { shard: row ? { ...row } : null, stats: null, recovery: null };
  }],
  [/^\/snapshot-repositories$/, (_m, _u, sc) => sc.repositories],
  [new RegExp(`^/snapshot-repositories/${seg}/snapshots$`), (m, _u, sc) => sc.snapshots[decodeURIComponent(m[1])] ?? []],
  [new RegExp(`^/snapshot-repositories/${seg}/snapshots/${seg}/status$`), (m, _u, sc) => {
    const snap = sc.snapshots[decodeURIComponent(m[1])]?.find((s) => s.name === decodeURIComponent(m[2]));
    const total = snap?.totalBytes ?? 0;
    const per = snap && snap.indices.length > 0 ? Math.round(total / snap.indices.length) : 0;
    return {
      snapshots: [{
        shards_stats: { done: snap?.shardsSuccessful ?? 0, total: snap?.shardsTotal ?? 0 },
        stats: { processed: { size_in_bytes: total }, total: { size_in_bytes: total } },
        indices: Object.fromEntries((snap?.indices ?? []).map((i) => [i, { stats: { total: { size_in_bytes: per } } }])),
      }],
    };
  }],
  [/^\/active-snapshots$/, (_m, _u, sc) => sc.activeSnapshots],
  [/^\/restored-indices$/, (_m, _u, sc) => sc.restoredIndices],
  [/^\/nodes\/allocation-exclusions$/, (_m, _u, sc) =>
    (sc.clusterSettings.transient["cluster.routing.allocation.exclude._name"] ?? "").split(",").filter(Boolean)],
  [/^\/active-restores$/, (_m, _u, sc) => sc.activeRestores],
  // Recovering for as long as the scenario has an in-progress restore, 38% of 96 GB.
  [/^\/restore-progress$/, (_m, u, sc) => {
    const requested = new Set(u.searchParams.get("indices")?.split(","));
    const shards = sc.activeRestores.filter(name => requested.has(name)).map(index => ({
      index, shard: 0, stage: "index", bytesRecovered: Math.round(0.38 * 96 * GB), bytesTotal: 96 * GB,
    }));
    return {
      done: !shards.length, shards, percent: shards.length ? 38 : 100,
      bytesRecovered: shards.length * Math.round(0.38 * 96 * GB), bytesTotal: shards.length * 96 * GB,
    };
  }],
  [/^\/snapshot-settings$/, () => [{ key: "indices.recovery.max_bytes_per_sec", value: "120mb", source: "persistent" }]],
  [/^\/index-templates$/, (_m, _u, sc) => sc.indexTemplates.map(({ template: _t, ...summary }) => summary)],
  [new RegExp(`^/index-templates/${seg}$`), (m, _u, sc) => {
    const template = sc.indexTemplates.find((t) => t.name === decodeURIComponent(m[1]))?.template;
    return template && { ...template, revision: "fixture-revision" };
  }],
  [/^\/component-templates$/, (_m, _u, sc) => sc.componentTemplates.map(({ template: _t, ...summary }) => summary)],
  [new RegExp(`^/component-templates/${seg}$`), (m, _u, sc) => {
    const template = sc.componentTemplates.find((t) => t.name === decodeURIComponent(m[1]))?.template;
    return template && { ...template, revision: "fixture-revision" };
  }],
];

// Mutating calls the harness never makes on purpose; answered so an
// accidental click cannot hit a real backend, but still logged as unmocked.
const POST: [RegExp, Handler][] = [
  [/^\/snapshot-cache\/refresh$/, (_m, _u, sc) => sc.overview.snapshotCache ?? { refreshedAt: new Date(NOW_MS).toISOString() }],
  [new RegExp(`^/indices/${seg}/shards/(\\d+)/explain$`), () => ({ index: "n/a", shard: 0, primary: true, current_state: "started" })],
  // Echoes the posted draft's own settings/mappings back as the "effective"
  // result, plus any other fixture template whose patterns also start with
  // the draft's first pattern - a stand-in for ES's own priority/pattern
  // resolution, good enough for the harness's layout/wiring checks.
  [new RegExp(`^/index-templates/${seg}/_simulate$`), (m, _u, sc, body) => {
    const name = decodeURIComponent(m[1]);
    const draft = body as { indexPatterns?: string[]; template?: { settings?: Record<string, unknown>; mappings?: Record<string, unknown> } };
    const firstPattern = draft.indexPatterns?.[0]?.replace(/\*/g, "");
    const overlapping = sc.indexTemplates
      .filter((t) => t.name !== name && firstPattern && t.template.indexPatterns.some((p) => p.replace(/\*/g, "").startsWith(firstPattern)))
      .map((t) => ({ name: t.name, indexPatterns: t.template.indexPatterns }));
    return {
      template: { settings: draft.template?.settings ?? {}, mappings: draft.template?.mappings ?? {} },
      overlapping,
    };
  }],
];

/** Per-render knobs a state's setup() turns before the page loads. */
export interface MockControl {
  /** Overview requests answered normally before every later one gets a 503; unset = never fail. */
  overviewOkCount?: number;
  /** Replaces the /api/me answer, e.g. a read-only user. */
  me?: Me;
  /** More clusters in /api/hosts after the scenario's own, so the top bar offers a choice. */
  extraHosts?: string[];
  /** Per-cluster grants returned by /api/hosts. */
  hostRoles?: Record<string, Pick<HostInfo, "role" | "permissions">>;
  /** 503 answers served so far; a state's act() waits on it. */
  overviewFailures: number;
}

/**
 * Answers every /api/** request from the scenario. Anything not listed is
 * answered 404 and pushed to `unmocked`, which lands in report.json.
 */
export async function installMockApi(page: Page, sc: Scenario, unmocked: string[], ctl: MockControl = { overviewFailures: 0 }): Promise<void> {
  let overviewServed = 0;
  await page.route(/\/api\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const full = url.pathname.replace(/^\/api/, "");
    const method = req.method();

    const { role, permissions, ...session } = ctl.me ?? sc.me;
    if (method === "GET" && full === "/me") return json(route, session);
    if (method === "GET" && full === "/hosts") {
      return json(route, [sc.host, ...(ctl.extraHosts ?? [])].map((name) => ({
        name,
        url: "https://opensearch.example.invalid:9200",
        ...(ctl.hostRoles?.[name] ?? { role: role ?? "", permissions }),
      })));
    }

    const hostPrefix = [sc.host, ...(ctl.extraHosts ?? [])]
      .map((host) => `/${encodeURIComponent(host)}`)
      .find((prefix) => full.startsWith(`${prefix}/`));
    if (hostPrefix) {
      const rest = full.slice(hostPrefix.length);
      if (method === "GET" && rest === "/overview") {
        overviewServed += 1;
        if (ctl.overviewOkCount !== undefined && overviewServed > ctl.overviewOkCount) {
          ctl.overviewFailures += 1;
          return json(route, { error: "upstream unavailable" }, 503);
        }
      }
      const table = method === "GET" ? GET : method === "POST" ? POST : [];
      for (const [re, handler] of table) {
        const m = rest.match(re);
        if (m) {
          const postData = req.postData();
          let body: unknown;
          if (postData) {
            try {
              body = JSON.parse(postData);
            } catch {
              // Non-JSON body: handlers that need it pass undefined through.
            }
          }
          return json(route, handler(m, url, sc, body));
        }
      }
    }
    unmocked.push(`${method} ${url.pathname}${url.search}`);
    return json(route, { error: `unmocked: ${method} ${url.pathname}` }, 404);
  });
}
