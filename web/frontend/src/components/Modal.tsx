import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { useViewportClass } from "../styles/breakpoints";
import styles from "./Modal.module.css";

interface Props {
  // Shown in header bar; omit for bare dialog.
  title?: ReactNode;
  // Extra content between title and close button.
  headerExtra?: ReactNode;
  // Pinned below the scrolling body.
  footer?: ReactNode;
  // Caps dialog width; "auto" shrinks to content width (for variable-width content).
  width?: number | "auto";
  // "top" pins below viewport top and grows with content; "center" (default) centers.
  align?: "center" | "top";
  // "drawer": right-docked slide-over. "details": picks by viewport.
  // "editor": like "details", with a stable popup when switching views.
  // "sheet": bottom sheet on phone. "modal" (default): centered.
  variant?: "modal" | "drawer" | "details" | "editor" | "sheet";
  // data-e2e hook for render checks.
  e2e?: string;
  // "start" top-aligns close button against multi-line title; "center" (default) centers.
  titleAlign?: "center" | "start";
  // "alertdialog" for destructive confirmations (screen readers interrupt).
  role?: "dialog" | "alertdialog";
  // Ignores backdrop clicks for dialogs with unsaved edits.
  disableBackdropClose?: boolean;
  children: ReactNode;
  onClose: () => void;
}

// Shared chrome for modals: backdrop, Escape, focus trap, and layout.
// Built on native <dialog> for top-layer stacking and automatic Escape handling.
export function Modal({
  title,
  headerExtra,
  footer,
  width = 640,
  align = "center",
  variant = "modal",
  titleAlign = "center",
  role = "dialog",
  disableBackdropClose = false,
  e2e,
  children,
  onClose,
}: Props) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const viewport = useViewportClass();
  const presentation = presentationFor(variant, viewport, align);
  const autoWidth = useAutoContentWidth(ref, bodyRef, width === "auto");

  // Ref callback runs immediately; only showModal() gives top layer and focus trap.
  const attach = useCallback((node: HTMLDialogElement | null) => {
    ref.current = node;
    if (node && !node.open) node.showModal();
  }, []);

  return (
    <dialog
      ref={attach}
      role={role}
      aria-labelledby={title ? titleId : undefined}
      className={`${styles.dialog} ${PRESENTATION_CLASS[presentation]}`}
      data-presentation={presentation}
      data-variant={variant}
      data-e2e={e2e}
      style={dialogWidth(presentation, width, autoWidth)}
      // React bubbles dialog events. Only the top dialog should close on Escape.
      onClose={(e) => {
        e.stopPropagation();
        onClose();
      }}
      onCancel={(e) => {
        e.stopPropagation();
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        // Stop propagation for nested dialogs (React synthetic events bubble to ancestor).
        e.stopPropagation();
        if (disableBackdropClose) return;
        // ::backdrop clicks land on dialog itself; "outside" means not in dialog box.
        if (e.target !== e.currentTarget) return;
        const box = e.currentTarget.getBoundingClientRect();
        const outside =
          e.clientX < box.left ||
          e.clientX > box.right ||
          e.clientY < box.top ||
          e.clientY > box.bottom;
        if (outside) onClose();
      }}
    >
      {(title || headerExtra) && (
        <div className={titleAlign === "start" ? `${styles.header} ${styles.headerTop}` : styles.header}>
          {title && (
            <span id={titleId} className={styles.title}>
              {title}
            </span>
          )}
          {headerExtra}
          <button type="button" className={styles.closeButton} onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
      )}
      <div ref={bodyRef} className={styles.body}>
        {children}
      </div>
      {footer && <div className={styles.footer}>{footer}</div>}
    </dialog>
  );
}

// Measure content width from DOM: fit-content doesn't work for flex-wrap descendants.
// overflow-x containers measure by their content, not clipped box.
function requiredContentWidth(body: HTMLElement, dialog: HTMLElement): number {
  // Set to max-content to measure; at current width it would only read the dialog's width.
  const savedWidth = dialog.style.width;
  dialog.style.width = "max-content";
  const bodyBox = body.getBoundingClientRect();
  // scrollWidth counts paddings; use offset-based readings and add padding.
  const trailingPadding = parseFloat(getComputedStyle(body).paddingRight) || 0;
  let required = body.scrollWidth;
  for (const el of body.querySelectorAll<HTMLElement>("*")) {
    const overflowX = getComputedStyle(el).overflowX;
    if (overflowX !== "auto" && overflowX !== "scroll") continue;
    const offsetFromBody = el.getBoundingClientRect().left - bodyBox.left;
    // Use child rects (scrollWidth rounds down); check each child.
    let contentWidth = el.scrollWidth;
    for (const child of el.children) {
      contentWidth = Math.max(contentWidth, child.getBoundingClientRect().width);
    }
    required = Math.max(required, offsetFromBody + contentWidth + trailingPadding);
  }
  dialog.style.width = savedWidth;
  return required;
}

// Measure content width for `width="auto"`. Re-measure on resize and DOM changes;
// async tables growing in their scrollbar trigger overflow-x descendants.
function useAutoContentWidth(
  dialogRef: RefObject<HTMLDialogElement | null>,
  bodyRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
): number | null {
  const [autoWidth, setAutoWidth] = useState<number | null>(null);

  useLayoutEffect(() => {
    if (!enabled) {
      setAutoWidth(null);
      return;
    }
    const body = bodyRef.current;
    const dialog = dialogRef.current;
    if (!body || !dialog) return;

    const resizeObserver = new ResizeObserver(measure);
    const trackedOverflowEls = new Set<Element>();

    function measure() {
      if (!body || !dialog) return;
      const dialogBox = dialog.getBoundingClientRect();
      const bodyBox = body.getBoundingClientRect();
      // Account for dialog chrome, body scrollbar (if present), and sub-pixel rounding.
      const chrome = dialogBox.width - bodyBox.width;
      const bodyScrollbar = body.offsetWidth - body.clientWidth;
      setAutoWidth(Math.ceil(requiredContentWidth(body, dialog) + chrome + bodyScrollbar) + 2);

      for (const el of body.querySelectorAll("*")) {
        const overflowX = getComputedStyle(el).overflowX;
        if ((overflowX === "auto" || overflowX === "scroll") && !trackedOverflowEls.has(el)) {
          trackedOverflowEls.add(el);
          resizeObserver.observe(el);
        }
      }
    }

    measure();
    resizeObserver.observe(body);
    const mutationObserver = new MutationObserver(measure);
    mutationObserver.observe(body, { childList: true, subtree: true, characterData: true });
    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, [enabled, dialogRef, bodyRef]);

  return enabled ? autoWidth : null;
}

type Presentation = "modal" | "top" | "drawer" | "popup" | "fullscreen" | "sheet";

const PRESENTATION_CLASS: Record<Presentation, string> = {
  modal: "",
  top: styles.dialogTop,
  drawer: styles.drawer,
  popup: styles.popup,
  fullscreen: styles.fullscreen,
  sheet: styles.sheet,
};

function presentationFor(
  variant: NonNullable<Props["variant"]>,
  viewport: ReturnType<typeof useViewportClass>,
  align: NonNullable<Props["align"]>,
): Presentation {
  if (variant === "drawer") return "drawer";
  if (variant === "details" || variant === "editor") {
    if (viewport === "wide") return "popup";
    if (viewport === "phone") return "fullscreen";
    return "drawer";
  }
  if (variant === "sheet" && viewport === "phone") return "sheet";
  return align === "top" ? "top" : "modal";
}

// Start with fit-content; replace with measured width once autoWidth is available.
function autoOrFitContent(autoWidth: number | null): string {
  return autoWidth === null ? "fit-content" : `${autoWidth}px`;
}

function dialogWidth(presentation: Presentation, width: number | "auto", autoWidth: number | null): CSSProperties | undefined {
  switch (presentation) {
    case "drawer":
      // fit-content with cap; allows table to be wider/narrower than fixed number.
      return width === "auto"
        ? { width: autoOrFitContent(autoWidth), maxWidth: "min(920px, 100vw)" }
        : { width: `min(${width}px, 100vw)` };
    case "fullscreen":
    case "sheet":
      return undefined;
    case "popup":
      // Same "auto" floor as drawer (centered instead of docked).
      return width === "auto"
        ? { width: autoOrFitContent(autoWidth), maxWidth: "min(920px, calc(100vw - 2 * var(--space-6)))" }
        : { width: `min(${width}px, calc(100vw - 2 * var(--space-6)))` };
    default:
      return width === "auto"
        ? { width: autoOrFitContent(autoWidth), maxWidth: "min(1100px, 100%)" }
        : { width: `min(${width}px, 100%)` };
  }
}
