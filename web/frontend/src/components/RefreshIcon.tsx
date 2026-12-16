interface Props {
  className?: string;
  /** Turns while a refresh is in flight. */
  spinning?: boolean;
}

/** Circular arrow, the usual "reload" mark. */
export function RefreshIcon({ className, spinning }: Props) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      data-spinning={spinning ? "" : undefined}
    >
      <path
        d="M13.5 8a5.5 5.5 0 1 1-1.61-3.89"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <path d="M13.9 1.9v3.4h-3.4z" fill="currentColor" />
    </svg>
  );
}
