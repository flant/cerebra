interface ThemeIconProps {
  className?: string;
}

/** Half-filled circle: follows the OS, so neither a sun nor a moon alone fits. */
export function SystemIcon({ className }: ThemeIconProps) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8 1.8a6.2 6.2 0 0 1 0 12.4z" fill="currentColor" />
    </svg>
  );
}

export function SunIcon({ className }: ThemeIconProps) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="3.4" fill="currentColor" />
      <g stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
        <path d="M8 1v1.6M8 13.4V15M15 8h-1.6M2.6 8H1" />
        <path d="M13.07 2.93l-1.13 1.13M4.06 11.94l-1.13 1.13M13.07 13.07l-1.13-1.13M4.06 4.06L2.93 2.93" />
      </g>
    </svg>
  );
}

export function MoonIcon({ className }: ThemeIconProps) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M13.8 10.2A6 6 0 0 1 5.8 2.2a6 6 0 1 0 8 8z" fill="currentColor" />
    </svg>
  );
}

export function MenuIcon({ className }: ThemeIconProps) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M2 4h12M2 8h12M2 12h12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
