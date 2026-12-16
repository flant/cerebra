/**
 * The Cerebra brandmark: an eye whose pupil is three shard chips, as drawn in
 * ShardBoard's matrix. The eye is the Cerebro inheritance; the chips say what
 * this one watches. They're fixed, not live — the mark names its subject the
 * way a weather icon shows sun and cloud at once; the live status is
 * ClusterHealthSummary's job.
 *
 * Two variants share the geometry:
 *   "mark" — an open bezel of three arcs, the app's own logo for the top bar.
 *   "disc" — the eye on a filled disc, whose circular silhouette survives 16px
 *            better; mirrored by public/favicon.svg.
 *
 * Every coordinate lands on a whole or half pixel of the 64px grid so the
 * shapes stay crisp when rasterized down to 28px and 16px, and the chips keep
 * ShardBoard's own proportion. Colors come from theme tokens, never literals:
 * a hardcoded fill would ignore the data-theme toggle.
 */

/** Brandmark visual variants: "mark" for the open bezel (topbar), "disc" for the filled disc (favicon). */
type BrandMarkVariant = "mark" | "disc";

/**
 * Left to right: green, yellow, red — the sequence a cluster degrades through,
 * which is the only reason three colors in a row read as health, not decoration.
 */
const CHIP_FILLS = ["var(--color-green)", "var(--color-yellow)", "var(--color-red)"];

/** Chip geometry per variant: [x positions], y, width, height, corner radius. */
const CHIP_GEOMETRY = {
  mark: { xs: [24, 30.5, 37], y: 28, w: 5, h: 8, rx: 1.5 },
  disc: { xs: [25, 30, 35], y: 28.5, w: 4, h: 7, rx: 1.3 },
} as const;

interface BrandMarkProps {
  variant?: BrandMarkVariant;
  className?: string;
  /**
   * Accessible name. Omit it (the default) wherever the mark sits next to the
   * "Cerebra" wordmark, so a screen reader doesn't read the name twice.
   */
  title?: string;
}

export function BrandMark({ variant = "mark", className, title }: BrandMarkProps) {
  const chips = CHIP_GEOMETRY[variant];

  return (
    <svg
      className={className}
      viewBox="0 0 64 64"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      {variant === "mark" ? (
        <path
          d="M32 7a25 25 0 0 1 21.7 12.5M53.7 44.5A25 25 0 0 1 10.3 44.5M10.3 19.5A25 25 0 0 1 32 7"
          fill="none"
          stroke="var(--color-accent)"
          strokeWidth="2.8"
          strokeLinecap="round"
          opacity="0.4"
        />
      ) : (
        <>
          <circle cx="32" cy="32" r="26" fill="var(--color-accent)" opacity="0.14" />
          <circle
            cx="32"
            cy="32"
            r="26"
            fill="none"
            stroke="var(--color-accent)"
            strokeWidth="2"
            opacity="0.5"
          />
        </>
      )}

      {/* Tighter inside the disc than the open bezel, so both variants keep
          the same optical margin. */}
      <path
        d={
          variant === "mark"
            ? "M12 32c5-10 11.5-15.5 20-15.5S47 22 52 32c-5 10-11.5 15.5-20 15.5S17 42 12 32z"
            : "M14 32c4.5-9 10.5-14 18-14s13.5 5 18 14c-4.5 9-10.5 14-18 14s-13.5-5-18-14z"
        }
        fill="none"
        stroke="var(--color-accent)"
        strokeWidth="3.4"
        strokeLinejoin="round"
      />

      {chips.xs.map((x, i) => (
        <rect
          key={x}
          x={x}
          y={chips.y}
          width={chips.w}
          height={chips.h}
          rx={chips.rx}
          fill={CHIP_FILLS[i]}
        />
      ))}
    </svg>
  );
}
