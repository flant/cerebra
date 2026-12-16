import type { Me } from "../../src/api/types";
import { featuredIndex } from "../fixtures/generator";
import { assertionIssue, type Issue } from "../checks";
import { CLICK_TIMEOUT, click, requireHook, TIMEOUT, type StateDef } from "./types";

/** A long e-mail login, the shape Dex hands over: the top bar must not cut it at the "@". */
const LONG_ACCOUNT = "infrastructure.administrator@example.com";

export const shellStates: StateDef[] = [
  {
    id: "shell-hosts", page: "shell", state: "hosts", route: "overview",
    setup: (mock) => {
      mock.extraHosts = ["demo-staging"];
    },
    // With a choice the picker is there, with both clusters.
    assert: async (page) => {
      const options = await page.locator("#host-select option").count();
      return options === 2 ? [] : [assertionIssue("#host-select", String(options), `expected the cluster picker with 2 clusters, found ${options} options`)];
    },
  },
  {
    id: "shell-identity-long", page: "shell", state: "identity-long", route: "overview",
    setup: (mock, sc) => {
      mock.me = { ...sc.me, username: LONG_ACCOUNT };
    },
    // One cluster: no picker; the account reads as a name, the full login stays reachable.
    assert: async (page) => {
      const issues: Issue[] = [];
      if ((await page.locator("#host-select").count()) > 0) issues.push(assertionIssue("#host-select", "", "a one-cluster setup shows a cluster picker"));
      const chip = page.locator('[data-e2e="identity"]');
      if ((await chip.count()) > 0) {
        const tip = (await chip.getAttribute("data-tooltip")) ?? "";
        if (!tip.includes(LONG_ACCOUNT)) issues.push(assertionIssue('[data-e2e="identity"]', tip, "the tooltip does not carry the full account"));
      }
      return issues;
    },
  },
  {
    id: "shell-identity-dialog", page: "shell", state: "identity-dialog", route: "overview", skipOnPhone: true,
    setup: (mock, sc) => {
      mock.me = { ...sc.me, username: LONG_ACCOUNT };
    },
    act: async ({ page }) => {
      await click(page.locator('[data-e2e="identity"]'), "account button");
      await page.getByRole("dialog").waitFor({ state: "visible", timeout: TIMEOUT });
    },
  },
  {
    id: "shell-phone-menu", page: "shell", state: "phone-menu", route: "overview", phoneOnly: true,
    act: async ({ page }) => {
      const button = await requireHook(page, '[data-e2e="phone-menu-button"]');
      await button.click({ timeout: CLICK_TIMEOUT });
      const menu = await requireHook(page, '[data-e2e="phone-menu"]');
      await menu.waitFor({ state: "visible", timeout: TIMEOUT });
    },
    // 3.2: the sheet is an open modal dialog on the bottom edge, as wide as the screen, with items a thumb can hit.
    assert: async (page) => {
      const issues: Issue[] = [];
      const sel = '[data-e2e="phone-menu"]';
      const f = await page.locator(sel).first().evaluate((el) => {
        const r = el.getBoundingClientRect();
        const items = Array.from(el.querySelectorAll("a, button")).map((i) => ({ text: (i.textContent ?? "").replace(/\s+/g, " ").trim(), h: i.getBoundingClientRect().height }));
        return {
          tag: el.tagName,
          open: (el as HTMLDialogElement).open,
          modal: el.matches(":modal"),
          label: el.getAttribute("aria-label"),
          left: r.left, right: r.right, bottom: r.bottom, width: r.width,
          vw: window.innerWidth, vh: window.innerHeight,
          items,
        };
      });
      if (f.tag !== "DIALOG" || !f.open || !f.modal) issues.push(assertionIssue(sel, f.tag, `expected an open modal <dialog>: open ${f.open}, modal ${f.modal}`));
      if (!f.label) issues.push(assertionIssue(sel, f.tag, "the dialog has no accessible name"));
      if (Math.abs(f.bottom - f.vh) > 1) issues.push(assertionIssue(sel, `bottom ${Math.round(f.bottom)}`, `the sheet ends ${Math.round(f.vh - f.bottom)}px above the bottom edge (${f.vh})`));
      if (Math.abs(f.width - f.vw) > 1 || Math.abs(f.left) > 1) issues.push(assertionIssue(sel, `${Math.round(f.width)}px at ${Math.round(f.left)}`, `the sheet is not as wide as the viewport (${f.vw})`));
      if (f.items.length === 0) issues.push(assertionIssue(sel, "", "the sheet has no items"));
      for (const i of f.items) {
        if (i.h < 40) issues.push(assertionIssue(`${sel} a, button`, i.text, `item is ${i.h.toFixed(1)}px high, below 40px`));
      }
      return issues;
    },
  },
  {
    // A read-only user, so the index details dialog carries "Requires ..." tooltips on its disabled actions.
    id: "dialog-tooltip", page: "dialog", state: "tooltip", route: "overview",
    setup: (mock, sc) => {
      const readOnly: Me = { ...sc.me, role: "viewer", permissions: sc.me.permissions.filter((p) => !/write|delete|relocate/.test(p)) };
      mock.me = readOnly;
    },
    act: async ({ page, scenario }) => {
      await click(page.locator(`button[data-index-label="${featuredIndex(scenario)}"]`), "index name button");
      const dialog = page.getByRole("dialog");
      await dialog.waitFor({ timeout: TIMEOUT });
      const anchor = dialog.locator("[data-tooltip]:visible").first();
      if ((await anchor.count()) === 0) throw new Error("no element with data-tooltip inside the open dialog");
      await anchor.hover({ timeout: TIMEOUT });
    },
    hover: ({ page }) => page.getByRole("dialog").locator("[data-tooltip]:visible").first(),
  },
];
