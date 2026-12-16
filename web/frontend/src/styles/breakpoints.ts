import { useSyncExternalStore } from "react";

/*
 * Viewport classes, the one place their numbers live. CSS cannot import this
 * file, so media queries repeat the numbers (see the comment at the top of
 * tokens.css); change both together.
 *
 *   phone    < 768px
 *   tablet   768 - 1279px
 *   desktop  1280 - 2199px
 *   wide     >= 2200px
 */
export const BREAKPOINTS = {
  tablet: 768,
  desktop: 1280,
  wide: 2200,
} as const;

export type ViewportClass = "phone" | "tablet" | "desktop" | "wide";

const QUERIES = [
  { cls: "wide", query: `(min-width: ${BREAKPOINTS.wide}px)` },
  { cls: "desktop", query: `(min-width: ${BREAKPOINTS.desktop}px)` },
  { cls: "tablet", query: `(min-width: ${BREAKPOINTS.tablet}px)` },
] as const;

// Server-side default and fallback for browsers without matchMedia
const FALLBACK: ViewportClass = "desktop";

function currentClass(): ViewportClass {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return FALLBACK;
  for (const { cls, query } of QUERIES) {
    if (window.matchMedia(query).matches) return cls;
  }
  return "phone";
}

function subscribe(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const lists = QUERIES.map(({ query }) => window.matchMedia(query));
  for (const list of lists) list.addEventListener("change", onChange);
  return () => {
    for (const list of lists) list.removeEventListener("change", onChange);
  };
}

/** The viewport class of the window, updated when a breakpoint is crossed. */
export function useViewportClass(): ViewportClass {
  return useSyncExternalStore(subscribe, currentClass, () => FALLBACK);
}

export function useMinWidth(px: number): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(`(min-width: ${px}px)`);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => window.matchMedia(`(min-width: ${px}px)`).matches,
    () => true,
  );
}
