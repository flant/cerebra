import type { ReactNode } from "react";
import styles from "./TogglePill.module.css";

interface Props {
  pressed: boolean;
  onToggle: () => void;
  // "pill": standalone. "row": item in scrolling list.
  variant?: "pill" | "row";
  disabled?: boolean;
  title?: string;
  e2e?: string;
  // Layout only from caller; never the pill's own look.
  className?: string;
  children: ReactNode;
}

// The standard on/off control (button with aria-pressed, not checkbox).
// Every toggle in the app uses this for consistent look and accessibility.
export function TogglePill({
  pressed,
  onToggle,
  variant = "pill",
  disabled = false,
  title,
  e2e,
  className,
  children,
}: Props) {
  const base = variant === "row" ? styles.row : styles.pill;
  const active = variant === "row" ? styles.rowActive : styles.pillActive;
  return (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={disabled}
      data-tooltip={title}
      data-e2e={e2e}
      className={className ? `${pressed ? active : base} ${className}` : pressed ? active : base}
      onClick={onToggle}
    >
      {variant === "row" && (
        <span className={styles.rowMark} aria-hidden="true">
          {pressed ? "✓" : ""}
        </span>
      )}
      {children}
    </button>
  );
}
