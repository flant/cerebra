import { expect, test, type Page } from "@playwright/test";
import { openPage } from "./helpers";

// A light system scheme on purpose: with no stored choice the app must still come up dark.
test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });

const DARK_BG = "#11161c";
const LIGHT_BG = "#eceef1";

function applied(page: Page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    return {
      attr: root.getAttribute("data-theme"),
      bg: getComputedStyle(root).getPropertyValue("--color-bg").trim(),
      stored: localStorage.getItem("cerebra-theme"),
    };
  });
}

test("dark by default under a light system scheme; the toggle cycles Dark, Light, System and the choice survives a reload", async ({ page }) => {
  const html = await (await page.request.get("/")).text();
  expect(html, "the first paint, before React runs").toContain('<html lang="en" data-theme="dark">');

  const { unmocked } = await openPage(page, "S", "overview");
  await expect.poll(() => applied(page)).toEqual({ attr: "dark", bg: DARK_BG, stored: null });

  // The top bar's toggle: the Overview toolbar has a "System" filter pill of its own.
  const toggle = (label: string) => page.getByRole("banner").getByRole("button", { name: label, exact: true });
  await toggle("Dark").click();
  await expect(toggle("Light")).toBeVisible();
  await expect.poll(() => applied(page)).toEqual({ attr: "light", bg: LIGHT_BG, stored: "light" });

  await page.reload();
  await expect(toggle("Light")).toBeVisible();
  await expect.poll(() => applied(page)).toEqual({ attr: "light", bg: LIGHT_BG, stored: "light" });

  // System under a light scheme: no attribute, the light tokens come from the media query.
  await toggle("Light").click();
  await expect(toggle("System")).toBeVisible();
  await expect.poll(() => applied(page)).toEqual({ attr: null, bg: LIGHT_BG, stored: "system" });

  await toggle("System").click();
  await expect(toggle("Dark")).toBeVisible();
  await expect.poll(() => applied(page)).toEqual({ attr: "dark", bg: DARK_BG, stored: "dark" });
  expect(unmocked).toEqual([]);
});
