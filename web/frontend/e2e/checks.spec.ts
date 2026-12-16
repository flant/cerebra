// Self-test of DOM checks; detects silent failures before rendering reports.
import { expect, test } from "@playwright/test";
import { runChecks, type IssueType } from "./checks";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

async function typesOf(page: import("@playwright/test").Page, html: string, only: IssueType[]): Promise<IssueType[]> {
  await page.setContent(`<style>body{margin:0;font:14px/20px sans-serif}button{padding:0;border:0;display:block;position:absolute}</style>${html}`);
  return (await runChecks(page, { only })).map((i) => i.type);
}

test.describe("checks self-test", () => {
  test("only a pinned toolbar may cover rows scrolling underneath it", async ({ page }) => {
    const html = `
      <div style="overflow:auto;height:100px">
        <div style="position:sticky;top:0;z-index:1;height:40px">
          <button style="width:100px;height:40px">add</button>
        </div>
        <div style="position:relative;height:300px">
          <button style="width:100px;height:40px;top:-30px">edit</button>
        </div>
      </div>`;
    const only: IssueType[] = ["interactive-overlap", "covered"];
    expect(await typesOf(page, html, only)).toEqual(only);
    await page.getByText("edit").evaluate((el) => { el.style.top = "0"; });
    await page.locator("body > div").evaluate((el) => { el.scrollTop = 30; });
    expect(await runChecks(page, { only })).toEqual([]);
  });

  test("interactive-touching flags gaps under 4px", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    const pair = (gap: number) => `<div><button style="left:0;top:0;width:50px;height:30px">a</button></div><div><button style="left:${50 + gap}px;top:0;width:50px;height:30px">b</button></div>`;
    expect(await typesOf(page, pair(3), ["interactive-touching"])).toEqual(["interactive-touching"]);
    expect(await typesOf(page, pair(4), ["interactive-touching"])).toEqual([]);
    expect(await typesOf(page, `<div data-e2e-allow="interactive-touching">${pair(3)}</div>`, ["interactive-touching"])).toEqual([]);
  });

  test("touch-target runs on phones only", async ({ page }) => {
    const small = (attrs: string) => `<button ${attrs} style="left:60px;top:0;width:44px;height:30px">small</button>`;
    const html = `<button style="left:0;top:0;width:44px;height:44px">ok</button>${small("")}`;
    await page.setViewportSize(PHONE);
    expect(await typesOf(page, html, ["touch-target"])).toEqual(["touch-target"]);
    expect(await typesOf(page, small('data-e2e-allow="touch-target"'), ["touch-target"])).toEqual([]);
    await page.setViewportSize(DESKTOP);
    expect(await typesOf(page, html, ["touch-target"])).toEqual([]);
  });

  test("touch-target measures a checkbox as its label", async ({ page }) => {
    await page.setViewportSize(PHONE);
    const row = (h: number) => `<label style="display:flex;align-items:center;left:0;top:0;width:200px;height:${h}px"><input type="checkbox" style="width:13px;height:13px">name</label>`;
    expect(await typesOf(page, row(44), ["touch-target"])).toEqual([]);
    expect(await typesOf(page, row(24), ["touch-target"])).toEqual(["touch-target"]);
  });

  test("truncated-identity needs the full name somewhere", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    const name = "an-index-name-that-is-much-too-long-for-its-box-2026.11.19";
    const box = (attrs: string) => `<span data-identity ${attrs} style="display:block;width:60px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${name}</span>`;
    expect(await typesOf(page, box(""), ["truncated-identity"])).toEqual(["truncated-identity"]);
    expect(await typesOf(page, box(`title="${name}"`), ["truncated-identity"])).toEqual([]);
    expect(await typesOf(page, box(`data-tooltip="${name}"`), ["truncated-identity"])).toEqual([]);
    expect(await typesOf(page, `<div data-tooltip="${name}">${box("")}</div>`, ["truncated-identity"])).toEqual([]);
    expect(await typesOf(page, `<span data-identity style="display:block;width:600px">${name}</span>`, ["truncated-identity"])).toEqual([]);
  });

  test("nowrap-violated flags a wrapped data-nowrap element", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    const cell = (attrs: string) => `<span data-nowrap ${attrs} style="display:block;width:60px">2026-11-19 12:00:00</span>`;
    expect(await typesOf(page, cell(""), ["nowrap-violated"])).toEqual(["nowrap-violated"]);
    expect(await typesOf(page, cell("").replace("display:block", "display:block;white-space:nowrap"), ["nowrap-violated"])).toEqual([]);
    expect(await typesOf(page, cell('data-e2e-allow="nowrap-violated"'), ["nowrap-violated"])).toEqual([]);
  });
});
