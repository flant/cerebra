// DOM layout checks for rendering audits; installable on pages for CI.
import type { Locator, Page } from "@playwright/test";

export type IssueType =
  | "page-overflow-x"
  | "interactive-overlap"
  | "interactive-touching"
  | "covered"
  | "truncated-text"
  | "wrapped-cell"
  | "offscreen-floating"
  | "tooltip-clipped"
  | "error-state"
  | "touch-target"
  | "truncated-identity"
  | "nowrap-violated"
  | "assertion";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Issue {
  type: IssueType;
  selector: string;
  text: string;
  rect: Rect | null;
  detail: string;
  fulltext?: boolean; // truncated-text: full text in title/aria-label/data-tooltip
}

export const ALL_CHECKS: IssueType[] = [
  "page-overflow-x",
  "interactive-overlap",
  "interactive-touching",
  "covered",
  "truncated-text",
  "wrapped-cell",
  "offscreen-floating",
  "tooltip-clipped",
  "error-state",
  "touch-target",
  "truncated-identity",
  "nowrap-violated",
  "assertion",
];

export const PHONE_MAX_WIDTH = 768; // touch-target check threshold
export const TOUCH_TARGET_MIN = 40;  // min touch target size
export const MIN_GAP = 4;           // interactive-touching threshold

// Failed assertion from StateDef.assert, reported alongside layout issues.
export function assertionIssue(selector: string, text: string, detail: string): Issue {
  return { type: "assertion", selector, text, rect: null, detail };
}

// Installs check helpers at window.__chk for browser-side checks.
export async function installChecks(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __chk?: unknown };
    if (w.__chk) return;

    const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u200b\u00ad]/g, "").replace(/\s+/g, " ").trim();
    const short = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
    // CSS-module classes are "_local_hash_line" in the production build.
    const cls = (c: string) => {
      const m = /^_?(.+?)_[A-Za-z0-9-]{5,6}(?:_\d+)?$/.exec(c);
      return m ? m[1] : c;
    };
    const one = (el: Element) => {
      let s = el.tagName.toLowerCase();
      const role = el.getAttribute("role");
      if (el.id) s += `#${el.id}`;
      const classes = Array.from(el.classList).slice(0, 2).map(cls);
      if (classes.length) s += `.${classes.join(".")}`;
      if (role) s += `[role=${role}]`;
      if (el.tagName === "TD" || el.tagName === "TH") {
        const cell = el as HTMLTableCellElement;
        const table = el.closest("table");
        const head = table?.tHead?.rows[0]?.cells[cell.cellIndex];
        const label = norm(head?.textContent).replace(/[▲▼]/g, "").trim();
        if (label) s += `[col=${short(label, 24)}]`;
      }
      return s;
    };
    const selector = (el: Element) => {
      const parts = [one(el)];
      let p = el.parentElement;
      for (let i = 0; i < 2 && p && p !== document.body; i += 1, p = p.parentElement) parts.unshift(one(p));
      return parts.join(" > ");
    };
    const label = (el: Element) => short(norm(el.getAttribute("aria-label") || el.textContent));
    const round = (n: number) => Math.round(n * 10) / 10;
    const rectOf = (r: { left: number; top: number; width: number; height: number }) => ({ x: round(r.left), y: round(r.top), w: round(r.width), h: round(r.height) });

    const visible = (el: Element) => {
      const he = el as HTMLElement;
      if (typeof he.checkVisibility === "function" && !he.checkVisibility({ checkVisibilityCSS: true })) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    // A pinned toolbar intentionally covers rows that have scrolled under it.
    const pinned = (el: Element) => {
      for (let parent = el.parentElement; parent; parent = parent.parentElement) {
        if (["visible", "clip"].includes(getComputedStyle(parent).overflowY)) continue;
        return parent.scrollTop > 0 && el.getBoundingClientRect().top <= parent.getBoundingClientRect().top + parent.clientTop;
      }
      return false;
    };

    // Floating = a layer that is meant to cover the page (dialog, menu, popover).
    const floatingRoot = (el: Element): Element | null => {
      for (let a: Element | null = el; a; a = a.parentElement) {
        if (a.matches("dialog, [role=dialog], [role=alertdialog], [role=menu], [role=listbox], [role=tooltip]")) return a;
        const cs = getComputedStyle(a);
        if (cs.position === "fixed") return a;
        if (cs.position === "sticky" && cs.top !== "auto" && pinned(a)) return a;
        if (cs.position === "absolute" && cs.zIndex !== "auto" && Number(cs.zIndex) > 0) return a;
      }
      return null;
    };

    // Bounding rect clipped by every overflow-clipping ancestor, or null if nothing is left.
    const clipped = (el: Element) => {
      const r = el.getBoundingClientRect();
      let l = r.left, t = r.top, rt = r.right, b = r.bottom;
      const cs0 = getComputedStyle(el);
      let skipping = cs0.position === "absolute";
      const fixed = cs0.position === "fixed";
      const op = (el as HTMLElement).offsetParent;
      for (let a = el.parentElement; a && !fixed; a = a.parentElement) {
        if (skipping) {
          if (a === op) skipping = false;
          else continue;
        }
        const cs = getComputedStyle(a);
        const ox = cs.overflowX !== "visible";
        const oy = cs.overflowY !== "visible";
        if (!ox && !oy) continue;
        const ar = a.getBoundingClientRect();
        let m = 0;
        if (cs.overflowX === "clip" || cs.overflowY === "clip") m = parseFloat(cs.overflowClipMargin.split(" ").find((p) => p.endsWith("px")) ?? "0") || 0;
        const cl = ar.left + (a as HTMLElement).clientLeft - (ox ? m : 0);
        const ct = ar.top + (a as HTMLElement).clientTop - (oy ? m : 0);
        const cr = ar.left + (a as HTMLElement).clientLeft + (a as HTMLElement).clientWidth + (ox ? m : 0);
        const cb = ar.top + (a as HTMLElement).clientTop + (a as HTMLElement).clientHeight + (oy ? m : 0);
        if (ox) { l = Math.max(l, cl); rt = Math.min(rt, cr); }
        if (oy) { t = Math.max(t, ct); b = Math.min(b, cb); }
        if (rt <= l || b <= t) return null;
      }
      return { left: l, top: t, right: rt, bottom: b, width: rt - l, height: b - t };
    };

    // A modal dialog makes everything behind it inert: scope checks to the topmost one.
    const scopeRoot = (): Element => {
      const open = Array.from(document.querySelectorAll("dialog[open]"));
      return open.length > 0 ? open[open.length - 1] : document.body;
    };

    const INTERACTIVE = 'button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=menuitem], [role=option], [role=checkbox]';

    const interactiveBoxes = () => {
      const items: InteractiveBox[] = [];
      for (const el of Array.from(scopeRoot().querySelectorAll(INTERACTIVE))) {
        if (!visible(el)) continue;
        const r = clipped(el);
        if (r) items.push({ el, r, fl: floatingRoot(el) });
      }
      return items.sort((a, b) => a.r.left - b.r.left);
    };

    // data-e2e-allow="type1,type2" on an element or an ancestor exempts it from those check types.
    const allowed = (el: Element, type: string) => {
      for (let a: Element | null = el; a; a = a.parentElement) {
        const v = a.getAttribute("data-e2e-allow");
        if (v && v.split(",").some((t) => t.trim() === type)) return true;
      }
      return false;
    };

    // Text clipped by the element's own box (overflow hidden/clip, ellipsis or line-clamp).
    const truncation = (el: Element) => {
      const he = el as HTMLElement;
      const cs = getComputedStyle(el);
      const clipsX = cs.overflowX === "hidden" || cs.overflowX === "clip";
      const lineClamp = cs.getPropertyValue("-webkit-line-clamp");
      const clampedY = lineClamp !== "" && lineClamp !== "none" && he.scrollHeight > he.clientHeight + 1;
      const clampedX = clipsX && he.scrollWidth > he.clientWidth + 1;
      if (!clampedX && !clampedY) return null;
      return {
        ellipsis: cs.textOverflow === "ellipsis" && clipsX,
        detail: clampedX ? `scrollWidth ${he.scrollWidth} > clientWidth ${he.clientWidth}` : `scrollHeight ${he.scrollHeight} > clientHeight ${he.clientHeight}`,
      };
    };

    // Whether title, aria-label or data-tooltip on el or its next 3 ancestors carries `full`.
    const fullTextAvailable = (el: Element, full: string) => {
      let a: Element | null = el;
      for (let d = 0; a && d < 4; d += 1, a = a.parentElement) {
        for (const attr of ["title", "aria-label", "data-tooltip"]) {
          const v = norm(a.getAttribute(attr));
          if (v && v.includes(full)) return true;
        }
      }
      return false;
    };

    // Most line boxes any text node under el occupies (Range.getClientRects), and the text of that node.
    const lineCount = (el: Element) => {
      let maxLines = 1;
      let text = "";
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!norm(n.textContent)) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0).sort((a, b) => a.top - b.top);
        const lines: { top: number; bottom: number }[] = [];
        for (const r of rects) {
          const line = lines.find((l) => Math.min(l.bottom, r.bottom) - Math.max(l.top, r.top) > Math.min(l.bottom - l.top, r.height) * 0.5);
          if (line) {
            line.top = Math.min(line.top, r.top);
            line.bottom = Math.max(line.bottom, r.bottom);
          } else lines.push({ top: r.top, bottom: r.bottom });
        }
        if (lines.length > maxLines) {
          maxLines = lines.length;
          text = norm(n.textContent);
        }
      }
      return { lines: maxLines, text };
    };

    w.__chk = { norm, short, cls, one, selector, label, round, rectOf, visible, floatingRoot, clipped, scopeRoot, interactiveBoxes, allowed, truncation, fullTextAvailable, lineCount, INTERACTIVE };
  });
}

type InteractiveBox = {
  el: Element;
  r: { left: number; top: number; right: number; bottom: number };
  fl: Element | null;
};

type Chk = {
  interactiveBoxes: () => InteractiveBox[];
  norm: (s: string | null | undefined) => string;
  short: (s: string, n?: number) => string;
  selector: (el: Element) => string;
  label: (el: Element) => string;
  round: (n: number) => number;
  rectOf: (r: { left: number; top: number; width: number; height: number }) => Rect;
  visible: (el: Element) => boolean;
  floatingRoot: (el: Element) => Element | null;
  clipped: (el: Element) => { left: number; top: number; right: number; bottom: number; width: number; height: number } | null;
  scopeRoot: () => Element;
  allowed: (el: Element, type: string) => boolean;
  truncation: (el: Element) => { ellipsis: boolean; detail: string } | null;
  fullTextAvailable: (el: Element, full: string) => boolean;
  lineCount: (el: Element) => { lines: number; text: string };
  INTERACTIVE: string;
};
declare global {
  interface Window {
    __chk: Chk;
  }
}

// ------------------------------------------------------------------ checks

/** Horizontal page scroll: documentElement wider than the viewport. */
export async function checkPageOverflowX(page: Page): Promise<Issue[]> {
  await installChecks(page);
  return page.evaluate(() => {
    const h = window.__chk;
    const de = document.documentElement;
    const vw = de.clientWidth;
    const sw = Math.max(de.scrollWidth, document.body.scrollWidth);
    if (sw <= vw) return [];
    // Widest offenders: elements poking past the right edge of the viewport.
    const offenders: { el: Element; right: number }[] = [];
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      if (!h.visible(el)) continue;
      // Clipped rect: content inside a scroll container (the shard table) is not page overflow.
      const r = h.clipped(el);
      if (r && r.right + window.scrollX > vw + 1) offenders.push({ el, right: r.right + window.scrollX });
    }
    offenders.sort((a, b) => b.right - a.right);
    const worst = offenders[0]?.el;
    return [{
      type: "page-overflow-x" as const,
      selector: worst ? h.selector(worst) : "html",
      text: worst ? h.short(h.label(worst), 40) : "",
      rect: { x: 0, y: 0, w: sw, h: de.clientHeight },
      detail: `scrollWidth ${sw} > viewport ${vw}; ${offenders.length} elements end past the right edge, widest ends at ${h.round(offenders[0]?.right ?? 0)}`,
    }];
  });
}

/** Visible interactive elements whose boxes intersect by more than 2px2. */
export async function checkInteractiveOverlap(page: Page): Promise<Issue[]> {
  await installChecks(page);
  return page.evaluate(() => {
    const h = window.__chk;
    const items = h.interactiveBoxes();
    const out: Issue[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const a = items[i];
      for (let j = i + 1; j < items.length && items[j].r.left < a.r.right; j += 1) {
        const b = items[j];
        const ix = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const iy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (ix <= 0 || iy <= 0 || ix * iy <= 2) continue;
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        // An overlay sitting over the page (menu over chips) is by design.
        if (a.fl !== b.fl) continue;
        if (h.allowed(a.el, "interactive-overlap") || h.allowed(b.el, "interactive-overlap")) continue;
        out.push({
          type: "interactive-overlap",
          selector: h.selector(a.el),
          text: `${h.label(a.el)} <-> ${h.label(b.el)}`,
          rect: h.rectOf({ left: Math.max(a.r.left, b.r.left), top: Math.max(a.r.top, b.r.top), width: ix, height: iy }),
          detail: `overlaps ${h.selector(b.el)} by ${h.round(ix)}x${h.round(iy)}px (${h.round(ix * iy)}px2)`,
        });
      }
    }
    return out;
  });
}

/**
 * Interactive elements that do not overlap but sit closer than MIN_GAP px
 * (while sharing more than 4px of the other axis). Elements with the same
 * parent are skipped, since segmented controls touch by design.
 */
export async function checkInteractiveTouching(page: Page): Promise<Issue[]> {
  await installChecks(page);
  return page.evaluate((minGap) => {
    const h = window.__chk;
    const items = h.interactiveBoxes();
    const out: Issue[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const a = items[i];
      for (let j = i + 1; j < items.length && items[j].r.left < a.r.right + minGap; j += 1) {
        const b = items[j];
        if (a.fl !== b.fl || a.el.parentElement === b.el.parentElement) continue;
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const ix = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const iy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (ix > 0 && iy > 0 && ix * iy > 2) continue; // a real overlap, reported by its own check
        // ix/iy <= 1 allows a 1px overlap; a negative value is the gap.
        const sideBySide = ix <= 1 && ix > -minGap && iy > 4;
        const stacked = iy <= 1 && iy > -minGap && ix > 4;
        if (!sideBySide && !stacked) continue;
        if (h.allowed(a.el, "interactive-touching") || h.allowed(b.el, "interactive-touching")) continue;
        out.push({
          type: "interactive-touching",
          selector: h.selector(a.el),
          text: `${h.label(a.el)} <-> ${h.label(b.el)}`,
          rect: h.rectOf({ left: Math.max(a.r.left, b.r.left), top: Math.max(a.r.top, b.r.top), width: Math.max(ix, 0), height: Math.max(iy, 0) }),
          detail: `touches ${h.selector(b.el)}: ${sideBySide ? `horizontal gap ${h.round(-ix)}px, ${h.round(iy)}px shared height` : `vertical gap ${h.round(-iy)}px, ${h.round(ix)}px shared width`}`,
        });
      }
    }
    return out;
  }, MIN_GAP);
}

/** Interactive element whose centre point hits something that is not it or its descendant. */
export async function checkCovered(page: Page): Promise<Issue[]> {
  await installChecks(page);
  return page.evaluate(() => {
    const h = window.__chk;
    const root = h.scopeRoot();
    const out: Issue[] = [];
    for (const el of Array.from(root.querySelectorAll(h.INTERACTIVE))) {
      if (!h.visible(el) || getComputedStyle(el).pointerEvents === "none") continue;
      const r = h.clipped(el);
      if (!r) continue;
      const cx = (r.left + r.right) / 2;
      const cy = (r.top + r.bottom) / 2;
      if (cx < 0 || cy < 0 || cx >= window.innerWidth || cy >= window.innerHeight) continue;
      const hit = document.elementFromPoint(cx, cy);
      if (!hit || el.contains(hit)) continue;
      if (h.floatingRoot(hit) !== h.floatingRoot(el)) continue;
      if (h.allowed(el, "covered")) continue;
      out.push({
        type: "covered",
        selector: h.selector(el),
        text: h.label(el),
        rect: h.rectOf({ left: r.left, top: r.top, width: r.right - r.left, height: r.bottom - r.top }),
        detail: `centre (${h.round(cx)}, ${h.round(cy)}) hits ${h.selector(hit)}${hit.contains(el) ? " (an ancestor)" : ""}`,
      });
    }
    return out;
  });
}

/** Text clipped by its own box (overflow hidden/clip, ellipsis or line-clamp). */
export async function checkTruncatedText(page: Page): Promise<Issue[]> {
  await installChecks(page);
  return page.evaluate(() => {
    const h = window.__chk;
    const root = h.scopeRoot();
    const out: Issue[] = [];
    const ownText = (el: Element) => {
      let t = "";
      for (const n of Array.from(el.childNodes)) if (n.nodeType === Node.TEXT_NODE) t += n.textContent ?? "";
      return h.norm(t);
    };
    for (const el of Array.from(root.querySelectorAll("*"))) {
      if (el.closest("svg, script, style")) continue;
      if (!ownText(el)) continue;
      const tr = h.truncation(el);
      if (!tr || !h.visible(el)) continue;
      if (h.allowed(el, "truncated-text")) continue;
      const full = h.norm(el.textContent);
      out.push({
        type: "truncated-text",
        selector: h.selector(el),
        text: h.short(full),
        rect: h.rectOf(el.getBoundingClientRect()),
        fulltext: h.fullTextAvailable(el, full),
        detail: `${tr.detail}${tr.ellipsis ? " (ellipsis)" : ""}`,
      });
    }
    return out;
  });
}

/**
 * An element marked data-identity (index, snapshot or node name) that is
 * truncated while its full text is nowhere to be read: no title, aria-label or
 * data-tooltip on it or its next ancestors. Ancestors up to the marked element
 * count too, so a wrapper can carry the tooltip for an inner ellipsis span.
 */
export async function checkTruncatedIdentity(page: Page): Promise<Issue[]> {
  await installChecks(page);
  return page.evaluate(() => {
    const h = window.__chk;
    const root = h.scopeRoot();
    const out: Issue[] = [];
    for (const id of Array.from(root.querySelectorAll("[data-identity]"))) {
      if (!h.visible(id) || h.allowed(id, "truncated-identity")) continue;
      const full = h.norm(id.textContent);
      if (!full) continue;
      for (const el of [id, ...Array.from(id.querySelectorAll("*"))]) {
        const tr = h.truncation(el);
        if (!tr || !h.visible(el)) continue;
        if (h.fullTextAvailable(el, full) || h.fullTextAvailable(id, full)) break;
        out.push({
          type: "truncated-identity",
          selector: h.selector(id),
          text: h.short(full),
          rect: h.rectOf(el.getBoundingClientRect()),
          detail: `${tr.detail}${tr.ellipsis ? " (ellipsis)" : ""}; no title, aria-label or data-tooltip with the full name`,
        });
        break;
      }
    }
    return out;
  });
}

/** th/td whose text renders on more than one line (line boxes counted via Range.getClientRects). */
export async function checkWrappedCells(page: Page): Promise<Issue[]> {
  await installChecks(page);
  return page.evaluate(() => {
    const h = window.__chk;
    const root = h.scopeRoot();
    const out: Issue[] = [];
    for (const cell of Array.from(root.querySelectorAll("th, td"))) {
      if (!h.visible(cell) || h.allowed(cell, "wrapped-cell")) continue;
      const { lines, text } = h.lineCount(cell);
      if (lines < 2) continue;
      const r = cell.getBoundingClientRect();
      out.push({
        type: "wrapped-cell",
        selector: h.selector(cell),
        text: h.short(text),
        rect: h.rectOf(r),
        detail: `${lines} lines in a ${h.round(r.width)}px wide cell`,
      });
    }
    return out;
  });
}

/** An element marked data-nowrap (time, duration, shards, progress) whose text renders on more than one line. */
export async function checkNowrap(page: Page): Promise<Issue[]> {
  await installChecks(page);
  return page.evaluate(() => {
    const h = window.__chk;
    const root = h.scopeRoot();
    const out: Issue[] = [];
    for (const el of Array.from(root.querySelectorAll("[data-nowrap]"))) {
      if (!h.visible(el) || h.allowed(el, "nowrap-violated")) continue;
      const { lines, text } = h.lineCount(el);
      if (lines < 2) continue;
      const r = el.getBoundingClientRect();
      out.push({
        type: "nowrap-violated",
        selector: h.selector(el),
        text: h.short(text || h.norm(el.textContent)),
        rect: h.rectOf(r),
        detail: `${lines} lines in a ${h.round(r.width)}px wide element marked data-nowrap`,
      });
    }
    return out;
  });
}

/**
 * Phones only: visible interactive elements under `min` px in either
 * dimension. Visually hidden inputs (sr-only, opacity 0) are skipped, their
 * visible label or wrapper is the target. A checkbox or radio inside a label
 * is measured as the label, which is what a finger hits.
 */
export async function checkTouchTargets(page: Page): Promise<Issue[]> {
  await installChecks(page);
  return page.evaluate(({ phoneMax, min }) => {
    if (window.innerWidth >= phoneMax) return [];
    const h = window.__chk;
    const root = h.scopeRoot();
    const out: Issue[] = [];
    for (const el of Array.from(root.querySelectorAll(h.INTERACTIVE))) {
      if (!h.visible(el) || !h.clipped(el)) continue;
      const cs = getComputedStyle(el);
      if (cs.pointerEvents === "none" || Number(cs.opacity) === 0) continue;
      const isCheck = el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio");
      const r = (isCheck ? el.closest("label") ?? el : el).getBoundingClientRect();
      if (r.width >= min && r.height >= min) continue;
      if (el instanceof HTMLInputElement && r.width <= 2 && r.height <= 2) continue;
      if (h.allowed(el, "touch-target")) continue;
      out.push({
        type: "touch-target",
        selector: h.selector(el),
        text: h.label(el),
        rect: h.rectOf(r),
        detail: `${h.round(r.width)}x${h.round(r.height)}px, below ${min}px in ${r.width < min ? "width" : ""}${r.width < min && r.height < min ? " and " : ""}${r.height < min ? "height" : ""}`,
      });
    }
    return out;
  }, { phoneMax: PHONE_MAX_WIDTH, min: TOUCH_TARGET_MIN });
}

/** Dialogs, drawers, popovers and menus whose box is not fully inside the viewport. */
export async function checkOffscreenFloating(page: Page): Promise<Issue[]> {
  await installChecks(page);
  return page.evaluate(() => {
    const h = window.__chk;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const sel = 'dialog[open], [role=dialog], [role=alertdialog], [role=menu], [role=listbox], [role=tooltip], [class*="popover" i], [class*="drawer" i], [class*="contextmenu" i], [class*="dropdown" i]';
    const found: Element[] = [];
    for (const el of Array.from(document.querySelectorAll(sel))) {
      if (!h.visible(el)) continue;
      const cs = getComputedStyle(el);
      if (!el.matches("dialog[open], [role]") && cs.position !== "fixed" && cs.position !== "absolute") continue;
      found.push(el);
    }
    const out: Issue[] = [];
    for (const el of found) {
      if (found.some((o) => o !== el && o.contains(el) && !el.matches("dialog[open]"))) continue;
      if (h.allowed(el, "offscreen-floating")) continue;
      const r = el.getBoundingClientRect();
      const edges: string[] = [];
      if (r.left < -0.5) edges.push(`left by ${h.round(-r.left)}`);
      if (r.top < -0.5) edges.push(`top by ${h.round(-r.top)}`);
      if (r.right > vw + 0.5) edges.push(`right by ${h.round(r.right - vw)}`);
      if (r.bottom > vh + 0.5) edges.push(`bottom by ${h.round(r.bottom - vh)}`);
      if (edges.length === 0) continue;
      out.push({
        type: "offscreen-floating",
        selector: h.selector(el),
        text: h.label(el),
        rect: h.rectOf(r),
        detail: `outside the ${vw}x${vh} viewport: ${edges.join(", ")}`,
      });
    }
    return out;
  });
}

/**
 * Computes the ::after box of every [data-tooltip] in the hover chain of
 * `target` from computed style (nothing hardcoded) and reports where it leaves
 * the viewport or an overflow-clipping ancestor (including the anchor itself).
 */
export async function checkTooltipClipped(page: Page, target: Locator): Promise<Issue[]> {
  await installChecks(page);
  return target.evaluate((start) => {
    const h = window.__chk;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const out: Issue[] = [];
    // TooltipLayer draws every tooltip in the top layer, where nothing can clip
    // or cover it: what's left to check is that it opened for this anchor and
    // stays inside the viewport.
    const layer = document.querySelector<HTMLElement>('[data-e2e="tooltip-layer"]');
    if (layer) {
      let anchor: Element | null = start;
      while (anchor && !anchor.hasAttribute("data-tooltip")) anchor = anchor.parentElement;
      const text = anchor?.getAttribute("data-tooltip") ?? "";
      let open = layer.dataset.open === "true";
      try {
        open = open || layer.matches(":popover-open");
      } catch {
        // No popover support: data-open is the only signal.
      }
      const selector = h.selector(anchor ?? start);
      if (!open || layer.textContent !== text) {
        out.push({ type: "tooltip-clipped", selector, text: h.norm(text), rect: null, detail: open ? `layer shows "${h.norm(layer.textContent)}"` : "tooltip not shown" });
        return out;
      }
      const r = layer.getBoundingClientRect();
      const parts: string[] = [];
      if (r.left < -0.5) parts.push(`left ${h.round(-r.left)}px`);
      if (r.top < -0.5) parts.push(`top ${h.round(-r.top)}px`);
      if (r.right > vw + 0.5) parts.push(`right ${h.round(r.right - vw)}px`);
      if (r.bottom > vh + 0.5) parts.push(`bottom ${h.round(r.bottom - vh)}px`);
      if (parts.length) out.push({ type: "tooltip-clipped", selector, text: h.norm(text), rect: h.rectOf(r), detail: `viewport: ${parts.join(", ")}` });
      return out;
    }
    for (let anchor: Element | null = start; anchor; anchor = anchor.parentElement) {
      if (!anchor.hasAttribute("data-tooltip") || h.allowed(anchor, "tooltip-clipped")) continue;
      const pcs = getComputedStyle(anchor, "::after");
      if (pcs.content === "none" || pcs.content === "normal" || pcs.display === "none") continue;
      const ar = anchor.getBoundingClientRect();
      const ha = anchor as HTMLElement;
      const matrix = new DOMMatrixReadOnly(pcs.transform === "none" ? undefined : pcs.transform);
      const w = parseFloat(pcs.width);
      const hh = parseFloat(pcs.height);
      const left = parseFloat(pcs.left);
      const top = parseFloat(pcs.top);
      if ([w, hh, left, top].some(Number.isNaN)) {
        out.push({ type: "tooltip-clipped", selector: h.selector(anchor), text: h.norm(anchor.getAttribute("data-tooltip")), rect: null, detail: `could not resolve ::after geometry (left=${pcs.left} top=${pcs.top} width=${pcs.width} height=${pcs.height})` });
        continue;
      }
      // Absolute box is positioned against the anchor's padding box.
      const box = { left: ar.left + ha.clientLeft + left + matrix.m41, top: ar.top + ha.clientTop + top + matrix.m42, width: w, height: hh };
      const right = box.left + box.width;
      const bottom = box.top + box.height;
      const reasons: string[] = [];
      const over = (name: string, cl: number, ct: number, cr: number, cb: number) => {
        const parts: string[] = [];
        if (box.left < cl - 0.5) parts.push(`left ${h.round(cl - box.left)}px`);
        if (box.top < ct - 0.5) parts.push(`top ${h.round(ct - box.top)}px`);
        if (right > cr + 0.5) parts.push(`right ${h.round(right - cr)}px`);
        if (bottom > cb + 0.5) parts.push(`bottom ${h.round(bottom - cb)}px`);
        if (parts.length) reasons.push(`${name}: ${parts.join(", ")}`);
      };
      over("viewport", 0, 0, vw, vh);
      for (let a: Element | null = anchor; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
        const cs = getComputedStyle(a);
        const ox = cs.overflowX !== "visible";
        const oy = cs.overflowY !== "visible";
        if (!ox && !oy) continue;
        const r = a.getBoundingClientRect();
        const ea = a as HTMLElement;
        let m = 0;
        if (cs.overflowX === "clip" || cs.overflowY === "clip") m = parseFloat(cs.overflowClipMargin.split(" ").find((p) => p.endsWith("px")) ?? "0") || 0;
        const L = r.left + ea.clientLeft;
        const T = r.top + ea.clientTop;
        over(
          `clipped by ${h.selector(a)} (overflow ${cs.overflowX}/${cs.overflowY}${m ? `, clip-margin ${m}px` : ""})`,
          ox ? L - m : -1e9,
          oy ? T - m : -1e9,
          ox ? L + ea.clientWidth + m : 1e9,
          oy ? T + ea.clientHeight + m : 1e9,
        );
      }
      if (reasons.length === 0) continue;
      out.push({
        type: "tooltip-clipped",
        selector: h.selector(anchor),
        text: h.norm(anchor.getAttribute("data-tooltip")),
        rect: h.rectOf({ left: box.left, top: box.top, width: box.width, height: box.height }),
        detail: reasons.join("; "),
      });
    }
    return out;
  });
}

/** An error banner instead of content: means a fixture is missing or wrong. */
export async function checkErrorState(page: Page): Promise<Issue[]> {
  await installChecks(page);
  return page.evaluate(() => {
    const h = window.__chk;
    const out: Issue[] = [];
    for (const el of Array.from(document.querySelectorAll("p, div, span"))) {
      if (el.children.length > 0) continue;
      const t = h.norm(el.textContent);
      if (/^(Failed to load|Unauthorized|No clusters are configured)/i.test(t) || t.includes("[object Object]")) {
        out.push({ type: "error-state", selector: h.selector(el), text: h.short(t), rect: h.rectOf(el.getBoundingClientRect()), detail: "error text rendered instead of content" });
      }
    }
    return out;
  });
}

export interface RunOptions {
  /** Anchor whose tooltip is shown; enables tooltip-clipped. */
  hover?: Locator;
  /** Subset of checks, default all. */
  only?: IssueType[];
}

export async function runChecks(page: Page, opts: RunOptions = {}): Promise<Issue[]> {
  const want = (t: IssueType) => !opts.only || opts.only.includes(t);
  const issues: Issue[] = [];
  if (want("page-overflow-x")) issues.push(...(await checkPageOverflowX(page)));
  if (want("interactive-overlap")) issues.push(...(await checkInteractiveOverlap(page)));
  if (want("interactive-touching")) issues.push(...(await checkInteractiveTouching(page)));
  if (want("covered")) issues.push(...(await checkCovered(page)));
  if (want("truncated-text")) issues.push(...(await checkTruncatedText(page)));
  if (want("wrapped-cell")) issues.push(...(await checkWrappedCells(page)));
  if (want("offscreen-floating")) issues.push(...(await checkOffscreenFloating(page)));
  if (want("tooltip-clipped") && opts.hover) issues.push(...(await checkTooltipClipped(page, opts.hover)));
  if (want("error-state")) issues.push(...(await checkErrorState(page)));
  if (want("touch-target")) issues.push(...(await checkTouchTargets(page)));
  if (want("truncated-identity")) issues.push(...(await checkTruncatedIdentity(page)));
  if (want("nowrap-violated")) issues.push(...(await checkNowrap(page)));
  return issues;
}
