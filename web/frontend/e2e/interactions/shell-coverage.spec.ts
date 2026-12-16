import { expect, test, type Page } from "@playwright/test";
import { buildScenario, featuredIndex, NOW_MS } from "../fixtures/generator";
import { installMockApi } from "../fixtures/mockApi";
import { waitReady } from "../states";
import { openPage } from "./helpers";

test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });

test("the navigation lists available pages in order and marks the active page", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "overview");
  const links = page.getByRole("navigation").getByRole("link");
  await expect(links).toHaveText(["Overview", "Nodes", "Templates", "Snapshots"]);
  const templates = page.getByRole("link", { name: "Templates" });
  await templates.click();
  await waitReady(page, "templates");
  await expect(templates).toHaveAttribute("aria-current", "page");
  expect(unmocked).toEqual([]);
});

test("root, cluster and unknown page routes choose the first readable page", async ({ page }) => {
  const sc = buildScenario("S");
  const unmocked: string[] = [];
  await installMockApi(page, sc, unmocked, {
    overviewFailures: 0,
    extraHosts: ["backup", "empty"],
    hostRoles: {
      backup: { role: "backup", permissions: ["snapshot:read"] },
      empty: { role: "empty", permissions: [] },
    },
  });
  for (const path of ["/", `/${sc.host}`, `/${sc.host}/bogus`]) {
    await page.goto(path);
    await expect(page).toHaveURL(`/${sc.host}/overview`);
    await waitReady(page, "overview");
  }
  await page.goto("/backup/nodes");
  await expect(page).toHaveURL("/backup/snapshots");
  await waitReady(page, "snapshots");
  await page.goto("/empty");
  await expect(page.getByText("Your role has no available pages on this cluster.")).toBeVisible();
  expect(unmocked).toEqual([]);
});

test("dark fallback works without storage and System follows live colour changes", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() { throw new DOMException("Storage blocked", "SecurityError"); },
    });
  });
  const { unmocked } = await openPage(page, "S", "overview");
  const bar = page.getByRole("banner");
  const body = page.locator("body");
  await expect(body).toHaveCSS("background-color", "rgb(17, 22, 28)");
  await bar.getByRole("button", { name: "Dark", exact: true }).click();
  await bar.getByRole("button", { name: "Light", exact: true }).click();
  await expect(bar.getByRole("button", { name: "System", exact: true })).toBeVisible();
  await expect(body).toHaveCSS("background-color", "rgb(236, 238, 241)");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(body).toHaveCSS("background-color", "rgb(17, 22, 28)");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(body).toHaveCSS("background-color", "rgb(236, 238, 241)");
  expect(unmocked).toEqual([]);
});

test("keyboard palette wraps, caps results and jumps to an index or node", async ({ page }) => {
  const { sc, unmocked } = await openPage(page, "S", "templates");
  const search = page.getByRole("textbox", { name: "Command palette search" });
  const results = page.getByRole("listbox", { name: "Search results" }).getByRole("option");
  await page.keyboard.press("Control+k");
  await expect(search).toBeFocused();
  await expect(results).toHaveCount(14);
  await expect(results.first()).toHaveAttribute("aria-selected", "true");
  await search.press("ArrowUp");
  await expect(results.last()).toHaveAttribute("aria-selected", "true");
  await search.press("ArrowDown");
  await expect(results.first()).toHaveAttribute("aria-selected", "true");
  await search.fill("1P/1R");
  await expect(results).toHaveCount(20);
  const index = featuredIndex(sc);
  await search.fill(index);
  await expect(results).toHaveCount(1);
  await search.press("Enter");
  await expect(page).toHaveURL(`/${sc.host}/overview?index=${encodeURIComponent(index)}`);
  await expect(page.locator("button[data-index-label]")).toHaveCount(1);
  await expect(page.locator("button[data-index-label]")).toHaveAttribute("data-index-label", index);

  await page.keyboard.press("Meta+k");
  await search.fill("os-data-");
  await expect(results).toHaveCount(sc.overview.nodes.length);
  await search.press("ArrowDown");
  const node = sc.overview.nodes[1].name;
  await expect(results.nth(1)).toContainText(node);
  await search.press("Enter");
  await expect(page).toHaveURL(`/${sc.host}/overview?node=${encodeURIComponent(node)}`);
  await expect(page.locator('[data-e2e="node-header"]')).toHaveCount(1);
  await expect(page.locator('[data-e2e="node-header"]')).toHaveAttribute("data-node", node);
  expect(unmocked).toEqual([]);
});

test("Jump keeps keyboard focus inside the palette and navigation survives a failed lookup", async ({ page }) => {
  const { sc, unmocked } = await openPage(page, "S", "templates");
  const jump = page.getByRole("button", { name: "Open command palette" });
  await page.getByRole("link", { name: "Snapshots", exact: true }).press("Tab");
  await expect(jump).toBeFocused();
  await expect(jump).toHaveCSS("outline-style", "solid");
  await expect(jump).toHaveCSS("outline-width", "2px");
  await jump.press("Enter");
  const search = page.getByRole("textbox", { name: "Command palette search" });
  await expect(search).toBeFocused();
  await page.locator('header [aria-label="Open command palette"]').evaluate((button) => button.focus());
  await expect(search).toBeFocused();
  await search.press("Tab");
  await expect(page.getByRole("dialog").getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  const lookup = `/api/${sc.host}/overview`;
  await page.route(lookup, (route) => route.fulfill({ status: 503, json: { error: "Unavailable" } }));
  const failed = page.waitForResponse((response) => new URL(response.url()).pathname === lookup && response.status() === 503);
  await jump.click();
  await failed;
  await search.fill("Backups & restores");
  await expect(page.getByRole("option")).toContainText("Go to Snapshots");
  await search.press("Enter");
  await waitReady(page, "snapshots");
  await expect(page).toHaveURL(`/${sc.host}/snapshots`);
  expect(unmocked).toEqual([]);
});

test("copy puts the exact index name on the clipboard and refocuses the confirmation", async ({ page }) => {
  const { sc, unmocked } = await openPage(page, "S", "overview");
  const index = featuredIndex(sc);
  await page.locator(`button[data-index-label="${index}"]`).click();
  const panel = page.locator('[data-e2e="details-panel"]');
  await panel.getByRole("button", { name: "Delete index", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Delete index", exact: true });
  const input = dialog.getByRole("textbox");
  const confirm = dialog.getByRole("button", { name: "Delete", exact: true });
  await expect(input).toBeFocused();
  await input.fill(index + " ");
  await expect(confirm).toBeDisabled();
  await input.clear();
  await dialog.getByRole("button", { name: "Copy to clipboard" }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await expect(confirm).toBeDisabled();
  await page.keyboard.press("Control+v");
  await expect(input).toHaveValue(index);
  await expect(confirm).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(panel).toBeVisible();
  expect(unmocked).toEqual([]);
});

function refreshCache(page: Page) {
  return page.getByRole("button", { name: /^Snapshots ·/ }).click();
}

test("Cerebra and backend errors stay readable until dismissed", async ({ page }) => {
  const sc = buildScenario("S");
  const unmocked: string[] = [];
  await installMockApi(page, sc, unmocked);
  await page.clock.install({ time: NOW_MS });
  await page.goto(`/${sc.host}/overview`);
  await waitReady(page, "overview");
  const alert = page.getByRole("alert");
  for (const error of ["Refresh failed", { type: "cluster_block_exception", reason: "Cluster is blocked" }]) {
    await page.route("**/snapshot-cache/refresh", (route) => route.fulfill({ status: 502, json: { error } }), { times: 1 });
    await refreshCache(page);
    const message = typeof error === "string" ? error : error.reason;
    await expect(alert).toContainText(message);
    await expect(alert).toHaveAttribute("aria-live", "assertive");
    await page.clock.fastForward(30_000);
    await expect(alert).toContainText(message);
    await expect(alert).not.toContainText("[object Object]");
    await alert.getByRole("button", { name: "Dismiss" }).click();
    await expect(alert).toHaveCount(0);
  }
  expect(unmocked).toEqual([]);
});

test("an API 401 requests a new root document", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "overview");
  await page.route("**/snapshot-cache/refresh", (route) => route.fulfill({ status: 401, json: { error: "Session expired" } }));
  // A client-side redirect would never request this replacement HTML.
  await page.route("/", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Sign in again</h1>" }));
  const navigation = page.waitForRequest((req) => req.isNavigationRequest() && new URL(req.url()).pathname === "/");
  await refreshCache(page);
  expect((await navigation).method()).toBe("GET");
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { name: "Sign in again" })).toBeVisible();
  expect(unmocked).toEqual([]);
});

test("the built UI loads scripts and both font families without external access", async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const external: string[] = [];
  const local = new Set<string>();
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.fallback();
    external.push(url.href);
    return route.abort();
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.origin === origin && response.ok()) local.add(url.pathname);
  });
  const { unmocked } = await openPage(page, "S", "overview");
  expect([...local].some((path) => path.endsWith(".js"))).toBe(true);
  for (const family of ["Inter", "IBM Plex Mono"]) {
    for (const weight of [400, 500, 600]) {
      const weights = await page.evaluate(async (descriptor) => {
        const faces = await document.fonts.load(descriptor, "Cerebra");
        return faces.filter((face) => face.status === "loaded").map((face) => face.weight);
      }, `${weight} 16px "${family}"`);
      expect(weights, `${family} ${weight}`).toContain(family === "Inter" ? "400 600" : String(weight));
    }
  }
  expect([...local].filter((path) => path.endsWith(".woff2")).sort()).toEqual([
    "/fonts/ibm-plex-mono-400-latin.woff2",
    "/fonts/ibm-plex-mono-500-latin.woff2",
    "/fonts/ibm-plex-mono-600-latin.woff2",
    "/fonts/inter-latin.woff2",
  ]);
  expect(external).toEqual([]);
  expect(unmocked).toEqual([]);
});

test("backup markers use distinct glyphs and accessible labels in both themes", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "overview");
  for (const theme of ["dark", "light"]) {
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(page.getByRole("button", { name: / is backed up$/ }).first()).toHaveText("✓");
    await expect(page.getByRole("button", { name: / has no snapshot$/ }).first()).toHaveText("–");
    if (theme === "dark") await page.getByRole("banner").getByRole("button", { name: "Dark", exact: true }).click();
  }
  expect(unmocked).toEqual([]);
});

test("the template picker exposes the complete field catalogue in category order", async ({ page }) => {
  const { unmocked } = await openPage(page, "S", "templates");
  await page.locator('[data-e2e="template-row"]').filter({ hasText: "app-events-template" }).getByRole("button").first().click();
  await page.getByRole("combobox", { name: "Field type" }).first().click();
  const list = page.locator('[data-e2e="field-type-list"]');
  await expect(list).toBeVisible();
  // Keep the expected catalogue independent of the picker data in src/mappings.ts.
  const groups = await list.evaluate((element) => {
    const result: string[][] = [];
    for (const row of Array.from(element.children)) {
      const option = row.querySelector('[role="option"]');
      if (row.firstElementChild !== option) result.push([row.firstElementChild?.textContent ?? ""]);
      // The selected option also carries a check mark in a child span.
      result.at(-1)?.push(option?.firstChild?.textContent ?? "");
    }
    return result;
  });
  expect(groups).toEqual([
    ["Core", "alias", "boolean", "binary"],
    ["String", "text", "match_only_text", "keyword", "constant_keyword", "icu_collation_keyword", "wildcard", "token_count", "version"],
    ["Numeric", "byte", "short", "integer", "long", "unsigned_long", "half_float", "float", "double", "scaled_float"],
    ["Date and time", "date", "date_nanos"],
    ["IP", "ip"],
    ["Geographic", "geo_point", "geo_shape"],
    ["Cartesian", "xy_point", "xy_shape"],
    ["Range", "integer_range", "long_range", "double_range", "float_range", "ip_range", "date_range"],
    ["Object", "object", "nested", "flat_object", "join"],
    ["Autocomplete", "completion", "search_as_you_type"],
    ["Vector", "knn_vector", "sparse_vector"],
    ["Specialized search", "semantic", "rank_feature", "rank_features", "percolator", "star_tree"],
  ]);
  expect(unmocked).toEqual([]);
});

test.describe("360px touch viewport", () => {
  test.use({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });

  test("the menu reaches every page without horizontal page scrolling", async ({ page }) => {
    const { sc, unmocked } = await openPage(page, "S", "overview");
    for (const route of ["nodes", "templates", "snapshots", "overview"] as const) {
      await page.getByRole("button", { name: "Menu", exact: true }).tap();
      const menu = page.getByRole("dialog", { name: "Menu" });
      await expect(menu).toBeInViewport({ ratio: 1 });
      await menu.locator(`a[href="/${sc.host}/${route}"]`).tap();
      await waitReady(page, route);
      await expect(menu).toHaveCount(0);
      await expect(page).toHaveURL(`/${sc.host}/${route}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), route).toBe(360);
    }
    expect(unmocked).toEqual([]);
  });

  test("the filter sheet narrows cards and Close index requires confirmation", async ({ page }) => {
    const { sc, unmocked } = await openPage(page, "S", "overview");
    const writes: string[] = [];
    page.on("request", (req) => {
      if (req.method() === "POST") writes.push(req.url());
    });
    const index = featuredIndex(sc);
    await expect(page.getByRole("button", { name: "Matrix", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: /Filter indices/ }).tap();
    const sheet = page.locator('[data-e2e="filter-sheet"]');
    await expect(sheet).toHaveAttribute("data-presentation", "sheet");
    await sheet.getByPlaceholder("Type to filter…").fill(index);
    await sheet.locator("button[aria-pressed]").tap();
    await sheet.getByRole("button", { name: "Close", exact: true }).tap();
    const cards = page.locator('[data-e2e="index-cards"] button[data-index-label]');
    await expect(cards).toHaveCount(1);
    await expect(cards).toHaveAttribute("data-index-label", index);
    await cards.tap();
    const details = page.locator('[data-e2e="details-panel"]');
    await expect(details).toHaveAttribute("data-presentation", "fullscreen");
    await details.getByRole("button", { name: "Close index", exact: true }).tap();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText(index);
    await confirm.getByRole("button", { name: "Cancel" }).tap();
    await expect(details).toBeVisible();
    expect(writes).toEqual([]);
    expect(unmocked).toEqual([]);
  });
});

test("topbar keeps tab labels single-line at 1280px and stays two rows on 768px tablet", async ({ page }) => {
  const sc = buildScenario("S");
  const unmocked: string[] = [];
  await installMockApi(page, sc, unmocked, { overviewFailures: 0, extraHosts: ["demo-staging"] });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/${sc.host}/templates`);
  await waitReady(page, "templates");
  const navLinks = page.getByRole("navigation").getByRole("link");
  for (const link of await navLinks.all()) {
    const lines = await link.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const tops = new Set(Array.from(range.getClientRects()).map((r) => Math.round(r.top)));
      return tops.size;
    });
    expect(lines, await link.textContent() ?? "").toBe(1);
  }

  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.locator('[data-e2e="template-row"]').first()).toBeVisible();
  const rowCount = await page.locator("header").evaluate((header) => {
    const tops = new Set(
      Array.from(header.querySelectorAll("a, button, select"))
        .filter((el) => el.getBoundingClientRect().height > 0)
        .map((el) => Math.round(el.getBoundingClientRect().top / 12)),
    );
    return tops.size;
  });
  expect(rowCount).toBe(2);

  // Templates table Delete button must stay inside the table box at 768px.
  const clip = await page.locator('[data-e2e="template-row"]').first().evaluate((row) => {
    const table = row.parentElement!.getBoundingClientRect();
    const del = row.querySelector('[data-e2e="template-delete"]')!.getBoundingClientRect();
    return del.right - table.right;
  });
  expect(clip).toBeLessThanOrEqual(0);
  expect(unmocked).toEqual([]);
});
