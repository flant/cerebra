import { expect, test, type Locator, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { linkSync, mkdirSync } from "node:fs";
import path from "node:path";
import { installCluster } from "./cluster";

const fps = 20;
const origin = "https://demo.invalid";
const dist = path.resolve("web/frontend/dist");

function camera(page: Page, directory: string) {
  let x = 660, y = 175, frame = 0;
  const filename = () => path.join(directory, String(frame++).padStart(4, "0") + ".png");

  async function shot(hold = 1, pulse = 0) {
    // A native popover stays above modal dialogs in the browser's top layer.
    await page.evaluate(({ x, y, pulse }) => {
      let pointer = document.querySelector<HTMLElement>("#demo-pointer");
      if (!pointer) {
        pointer = document.createElement("div");
        pointer.id = "demo-pointer";
        pointer.popover = "manual";
        pointer.style.cssText = "position:fixed;inset:auto;margin:0;padding:0;border:0;background:none;pointer-events:none;overflow:visible";
        pointer.innerHTML = '<svg width="32" height="38" viewBox="0 0 32 38" style="filter:drop-shadow(0 2px 3px #000b)"><path d="M2 2L27 22L17 23L22 33L16 36L11 25L3 32Z" fill="white" stroke="#0a1525" stroke-width="2"/></svg><i></i>';
        document.body.append(pointer);
      }
      pointer.hidePopover();
      pointer.showPopover();
      pointer.style.left = (x - 2) + "px";
      pointer.style.top = (y - 2) + "px";
      const ring = pointer.querySelector("i")!;
      const r = 9 + pulse * 4;
      ring.style.cssText = "position:absolute;border-radius:50%;border:3px solid #53edff;background:#4fdfff44;left:2px;top:2px;transform:translate(-50%,-50%);";
      ring.style.width = ring.style.height = 2 * r + "px";
      ring.style.opacity = pulse ? String(1.2 - pulse / 7) : "0";
    }, { x, y, pulse });
    const file = filename();
    await page.screenshot({ path: file, animations: "disabled" });
    for (let i = 1; i < hold; i++) linkSync(file, filename());
  }

  async function animate(steps: number, draw: (t: number) => Promise<void>) {
    for (let i = 1; i <= steps; i++) {
      await draw(0.5 - Math.cos(Math.PI * i / steps) / 2);
      await shot();
    }
  }

  async function move(toX: number, toY: number) {
    const dx = toX - x, dy = toY - y;
    const startX = x, startY = y;
    await animate(8 + Math.round(Math.hypot(dx, dy) / 110), async t => {
      x = Math.round(startX + t * dx);
      y = Math.round(startY + t * dy - 16 * Math.sin(t * Math.PI));
      await page.mouse.move(x, y);
    });
  }

  async function click(target: Locator) {
    await expect(target).toBeInViewport();
    const box = (await target.boundingBox())!;
    await move(box.x + box.width / 2, box.y + box.height / 2);
    await shot(2, 1);
    await target.click();
    for (let i = 2; i <= 7; i++) await shot(1, i);
  }

  async function scrollTo(target: Locator) {
    await target.waitFor();
    await animate(15, async t => {
      await target.evaluate((el, t) => {
        let container = el.parentElement!;
        while (container.parentElement && !/(auto|scroll)/.test(getComputedStyle(container).overflowY)) {
          container = container.parentElement;
        }
        const offset = el.getBoundingClientRect().top - container.getBoundingClientRect().top;
        container.scrollTop = t * (container.scrollTop + offset - 30);
      }, t);
    });
  }

  function encode(name: string) {
    mkdirSync("docs/assets", { recursive: true });
    const args = ["-loglevel", "error", "-y", "-framerate", String(fps), "-i", path.join(directory, "%04d.png")];
    const palette = path.join(directory, "palette.png");
    execFileSync("ffmpeg", [...args, "-vf", "palettegen=stats_mode=diff", "-frames:v", "1", palette]);
    execFileSync("ffmpeg", [...args, "-i", palette, "-lavfi", "paletteuse=dither=none:diff_mode=rectangle",
      "-loop", "0", "docs/assets/" + name + ".gif"]);
  }
  return { shot, click, move, scrollTo, encode };
}

for (const name of ["shards", "templates", "restore"]) {
  test(name, async ({ page }, info) => {
    const missing: string[] = [];
    page.on("pageerror", error => missing.push(error.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (url.pathname === "/demo/overview") return route.fulfill({ path: path.join(dist, "index.html") });
        if (/^\/(assets\/|fonts\/|favicon\.svg)/.test(url.pathname)) {
          return route.fulfill({ path: path.join(dist, url.pathname) });
        }
      }
      missing.push(url.href);
      return route.abort();
    });
    await installCluster(page, missing);
    await page.goto(origin + "/demo/overview");
    await expect(page.locator('[data-e2e="node-header"]')).toHaveCount(6);
    await page.evaluate(() => document.fonts.ready);
    const { click, move, shot, scrollTo, encode } = camera(page, info.outputDir);
    const link = (name: string) => page.getByRole("link", { name, exact: true });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    await shot(name === "shards" ? 36 : 14);
    if (name === "shards") {
      await click(link("Nodes"));
      await expect(page.locator('td[data-label="Load"]')).toHaveCount(6);
      await move(332, 595);
      await shot(37);
      await click(link("Overview"));
      await shot(19);
      await click(button("Matrix"));
      await shot(27);
      await click(page.locator('[data-shard-key$="::p"]').nth(3));
      await expect(dialog.getByText("Shard state")).toBeVisible();
      await move(1050, 620);
      await shot(53);
    } else if (name === "templates") {
      await click(link("Templates"));
      await shot(26);
      await click(button("logs-template"));
      await shot(28);
      await move(980, 590);
      await scrollTo(dialog.getByText("Settings", { exact: true }));
      await shot(36);
      await click(button("Preview effective settings"));
      const result = dialog.locator('[data-e2e="simulate-preview-result"]');
      await result.getByText("Mappings", { exact: true }).waitFor();
      await scrollTo(result);
      await expect(result.getByText("Mappings", { exact: true })).toBeInViewport();
      await shot(62);
    } else {
      await click(link("Snapshots"));
      await shot(22);
      await click(page.locator('[data-e2e="snapshot-row"] button[data-tooltip="Show details"]').first());
      await shot(24);
      await click(dialog.getByRole("button", { name: "Restore", exact: true }));
      await shot(18);
      await click(button("Clear"));
      await click(page.locator('[data-e2e="restore-index-name"]').first());
      const prefix = page.locator("#restore-prefix");
      await click(prefix);
      await prefix.selectText();
      for (const char of "review") {
        await page.keyboard.type(char);
        await shot(2);
      }
      await click(page.locator("#restore-replicas"));
      await page.keyboard.type("1");
      await click(button("Include aliases"));
      await expect(dialog.getByRole("button", { name: /^Restore 1 index / })).toBeEnabled();
      await move(1075, 720);
      await shot(44);
    }
    expect(missing).toEqual([]);
    encode(name);
  });
}
