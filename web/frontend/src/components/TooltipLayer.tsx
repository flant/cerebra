import { useEffect, useRef } from "react";
import { placeTooltip } from "../tooltipPlacement";
import styles from "./TooltipLayer.module.css";

const POLL_MS = 200;
const TOOLTIP_ID = "cerebra-tooltip";

/** The innermost hovered element carrying a tooltip. Read from the :hover
 *  chain rather than pointer events because disabled buttons, whose tooltip
 *  says why they are disabled, get no pointer events in some browsers. */
function hoveredAnchor(): HTMLElement | null {
  const chain = document.querySelectorAll(":hover");
  for (let i = chain.length - 1; i >= 0; i--) {
    const el = chain[i];
    if (el instanceof HTMLElement && el.dataset.tooltip) return el;
  }
  return null;
}

function supportsPopover(el: HTMLElement): boolean {
  return typeof el.showPopover === "function";
}

/**
 * The one tooltip for every [data-tooltip] in the app. It lives in the
 * browser's top layer (Popover API), so no scroll container clips it, no sticky
 * header covers it and it draws above an open modal <dialog>. Call sites keep
 * only the attribute; data-tooltip-pos="below" and data-tooltip-align still act
 * as placement hints.
 */
export function TooltipLayer() {
  const tipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const tip = tipRef.current;
    if (!tip) return;
    const popover = supportsPopover(tip);
    if (!popover) tip.dataset.fallback = "true";

    let anchor: HTMLElement | null = null;
    let focusAnchor: HTMLElement | null = null;
    // A press usually opens a menu or dialog the tooltip would cover; stay
    // hidden until the pointer leaves the element it pressed.
    let suppressed: HTMLElement | null = null;
    let frame = 0;

    function isOpen(): boolean {
      return popover ? tip!.matches(":popover-open") : tip!.dataset.open === "true";
    }

    function hide() {
      if (anchor && anchor.getAttribute("aria-describedby") === TOOLTIP_ID) anchor.removeAttribute("aria-describedby");
      anchor = null;
      if (!isOpen()) return;
      if (popover) tip!.hidePopover();
      else tip!.dataset.open = "false";
    }

    function position() {
      if (!anchor) return;
      const align = anchor.dataset.tooltipAlign;
      const placement = placeTooltip(
        anchor.getBoundingClientRect(),
        { width: tip!.offsetWidth, height: tip!.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        anchor.dataset.tooltipPos === "below" ? "below" : "above",
        align === "start" || align === "end" ? align : "center",
      );
      tip!.style.top = `${placement.top}px`;
      tip!.style.left = `${placement.left}px`;
      tip!.dataset.side = placement.side;
    }

    function show(next: HTMLElement) {
      const text = next.dataset.tooltip ?? "";
      // Same anchor and text: only follow it, polls re-render and move rows.
      if (next === anchor && tip!.textContent === text && isOpen()) {
        position();
        return;
      }
      if (anchor && anchor !== next) hide();
      anchor = next;
      tip!.textContent = text;
      if (!next.hasAttribute("aria-describedby")) next.setAttribute("aria-describedby", TOOLTIP_ID);
      // Re-opening puts it on top of the top-layer stack, above a dialog
      // opened since it was last shown.
      if (popover) {
        if (isOpen()) tip!.hidePopover();
        tip!.showPopover();
      } else {
        tip!.dataset.open = "true";
      }
      position();
    }

    function update() {
      frame = 0;
      if (anchor && !anchor.isConnected) hide();
      const target = focusAnchor ?? hoveredAnchor();
      if (suppressed && target !== suppressed) suppressed = null;
      if (!target || target === suppressed) {
        hide();
        return;
      }
      show(target);
    }

    function schedule() {
      if (!frame) frame = requestAnimationFrame(update);
    }

    function onPointerDown() {
      suppressed = anchor;
      hide();
    }

    function onFocusIn(e: FocusEvent) {
      const el = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-tooltip]") : null;
      focusAnchor = el && el.matches(":focus-visible") ? el : null;
      schedule();
    }

    function onFocusOut() {
      focusAnchor = null;
      schedule();
    }

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && anchor) {
        suppressed = anchor;
        focusAnchor = null;
        hide();
      }
    }

    function onViewportChange() {
      if (anchor && !frame) frame = requestAnimationFrame(() => {
        frame = 0;
        position();
      });
    }

    const poll = window.setInterval(schedule, POLL_MS);
    document.addEventListener("pointermove", schedule, { passive: true });
    document.addEventListener("pointerover", schedule, { passive: true });
    document.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onViewportChange, { capture: true, passive: true });
    window.addEventListener("resize", onViewportChange, { passive: true });
    return () => {
      window.clearInterval(poll);
      if (frame) cancelAnimationFrame(frame);
      document.removeEventListener("pointermove", schedule);
      document.removeEventListener("pointerover", schedule);
      document.removeEventListener("pointerdown", onPointerDown, { capture: true });
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onViewportChange, { capture: true });
      window.removeEventListener("resize", onViewportChange);
      hide();
    };
  }, []);

  return <div ref={tipRef} id={TOOLTIP_ID} role="tooltip" popover="manual" className={styles.tooltip} data-e2e="tooltip-layer" />;
}
